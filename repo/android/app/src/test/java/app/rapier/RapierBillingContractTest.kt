// SPDX-License-Identifier: AGPL-3.0-only
package app.rapier

import android.app.Activity
import android.app.Application
import android.content.Context
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class RapierBillingContractTest {
    private val controllers = mutableListOf<ActivityController<MainActivity>>()

    @Before
    fun setUp() {
        RapierBilling.resetAcknowledgementsForTest()
    }

    @After
    fun tearDown() {
        RapierBilling.resetAcknowledgementsForTest()
        controllers.forEach { runCatching { it.destroy() } }
        controllers.clear()
    }

    private fun billingResult(code: Int, message: String = ""): BillingResult =
        BillingResult.newBuilder().setResponseCode(code).setDebugMessage(message).build()

    private fun playPurchase(
        token: String,
        products: List<String> = listOf(BuildConfig.PRO_PRODUCT_ID),
        pending: Boolean = false,
        acknowledged: Boolean = false,
        packageName: String = BuildConfig.APPLICATION_ID,
    ): Purchase {
        val json = JSONObject()
            .put("packageName", packageName)
            .put("token", token)
            .put("purchaseToken", token)
            .put("purchaseState", if (pending) 4 else 0)
            .put("acknowledged", acknowledged)
        if (products.size == 1) {
            json.put("productId", products.single())
        } else {
            json.put("productIds", JSONArray(products))
        }
        return Purchase(json.toString(), "sig-$token")
    }

    private data class ProStateSnapshot(
        val app: String,
        val product: String,
        val revision: Long,
        val state: String,
        val ownership: String,
        val message: String,
    )

    private fun reduceSharedProState(current: ProStateSnapshot, raw: JSONObject): ProStateSnapshot {
        val keys = raw.keys().asSequence().toSet()
        if (keys != EXPECTED_KEYS) return current
        val app = raw.opt("app") as? String ?: return current
        val product = raw.opt("product") as? String ?: return current
        if (app != current.app || product != current.product) return current
        val revisionValue = raw.opt("revision")
        val revision = when (revisionValue) {
            is Int -> revisionValue.toLong()
            is Long -> revisionValue
            else -> return current
        }
        if (revision < 0L || revision <= current.revision) return current
        val state = raw.opt("state") as? String ?: return current
        val ownership = raw.opt("ownership") as? String ?: return current
        val message = raw.opt("message") as? String ?: return current
        if (state !in VALID_STATES || ownership !in VALID_OWNERSHIPS) return current
        if (state == RapierProducts.PRO_STATE_UNLOCKED && ownership != RapierProducts.PRO_OWNERSHIP_OWNED) return current
        if (ownership == RapierProducts.PRO_OWNERSHIP_ABSENT && state == RapierProducts.PRO_STATE_UNLOCKED) return current

        val effectiveOwnership = when {
            ownership == RapierProducts.PRO_OWNERSHIP_UNKNOWN && current.ownership == RapierProducts.PRO_OWNERSHIP_OWNED ->
                RapierProducts.PRO_OWNERSHIP_OWNED
            else -> ownership
        }
        val effectiveState = when {
            effectiveOwnership == RapierProducts.PRO_OWNERSHIP_OWNED && state != RapierProducts.PRO_STATE_CHECKING ->
                RapierProducts.PRO_STATE_UNLOCKED
            ownership == RapierProducts.PRO_OWNERSHIP_UNKNOWN && current.state == RapierProducts.PRO_STATE_PENDING ->
                RapierProducts.PRO_STATE_PENDING
            else -> state
        }
        return ProStateSnapshot(app, product, revision, effectiveState, effectiveOwnership, message)
    }

    private class FakePlayGateway : PlayBillingGateway {
        override var isReady: Boolean = false
        var connectResponseCode: Int = BillingClient.BillingResponseCode.OK
        var launchResponseCode: Int = BillingClient.BillingResponseCode.OK
        var launchCount: Int = 0
        var connectCount: Int = 0
        var endCount: Int = 0
        lateinit var listener: PurchasesUpdatedListener
        var connectionListener: BillingClientStateListener? = null
        val pendingConnections = ArrayDeque<BillingClientStateListener>()
        var holdConnection: Boolean = false
        val ownershipCallbacks = ArrayDeque<(BillingResult, List<Purchase>) -> Unit>()
        val catalogCallbacks = ArrayDeque<Pair<String, (BillingResult, List<PlayCatalogProduct>) -> Unit>>()
        val ackCallbacks = ArrayDeque<Pair<String, (BillingResult) -> Unit>>()
        val consumeCallbacks = ArrayDeque<Pair<String, (BillingResult, String) -> Unit>>()
        val launchedProducts = mutableListOf<Pair<String, String>>()

        override fun startConnection(listener: BillingClientStateListener) {
            connectCount += 1
            connectionListener = listener
            if (holdConnection) {
                pendingConnections.addLast(listener)
                return
            }
            isReady = connectResponseCode == BillingClient.BillingResponseCode.OK
            listener.onBillingSetupFinished(
                BillingResult.newBuilder().setResponseCode(connectResponseCode).build()
            )
        }

        fun finishHeldConnection(code: Int = connectResponseCode) {
            val pending = pendingConnections.removeFirst()
            isReady = code == BillingClient.BillingResponseCode.OK
            pending.onBillingSetupFinished(BillingResult.newBuilder().setResponseCode(code).build())
        }

        fun disconnect() {
            isReady = false
            connectionListener?.onBillingServiceDisconnected()
        }

        override fun endConnection() {
            isReady = false
            endCount += 1
        }

        override fun queryPurchases(callback: (BillingResult, List<Purchase>) -> Unit) {
            ownershipCallbacks.addLast(callback)
        }

        fun deliverInventory(
            purchases: List<Purchase> = emptyList(),
            code: Int = BillingClient.BillingResponseCode.OK,
        ) {
            val cb = ownershipCallbacks.removeFirst()
            cb(BillingResult.newBuilder().setResponseCode(code).build(), purchases)
            ShadowLooper.idleMainLooper()
        }

        override fun queryProduct(productId: String, callback: (BillingResult, List<PlayCatalogProduct>) -> Unit) {
            catalogCallbacks.addLast(productId to callback)
        }

        fun deliverCatalog(
            products: List<Pair<String, String?>> = listOf(BuildConfig.PRO_PRODUCT_ID to "offer-pro"),
            code: Int = BillingClient.BillingResponseCode.OK,
        ) {
            val (_, cb) = catalogCallbacks.removeFirst()
            val items = if (code == BillingClient.BillingResponseCode.OK) {
                products.map { (id, offer) ->
                    PlayCatalogProduct(id, offer) { _: Activity, token: String ->
                        launchCount += 1
                        launchedProducts.add(id to token)
                        BillingResult.newBuilder().setResponseCode(launchResponseCode).build()
                    }
                }
            } else emptyList()
            cb(BillingResult.newBuilder().setResponseCode(code).build(), items)
            ShadowLooper.idleMainLooper()
        }

        fun deliverUpdate(
            purchases: List<Purchase>? = null,
            code: Int = BillingClient.BillingResponseCode.OK,
        ) {
            listener.onPurchasesUpdated(BillingResult.newBuilder().setResponseCode(code).build(), purchases)
            ShadowLooper.idleMainLooper()
        }

        override fun acknowledgePurchase(purchaseToken: String, callback: (BillingResult) -> Unit) {
            ackCallbacks.addLast(purchaseToken to callback)
        }

        fun deliverAck(code: Int = BillingClient.BillingResponseCode.OK): String {
            val (token, cb) = ackCallbacks.removeFirst()
            cb(BillingResult.newBuilder().setResponseCode(code).build())
            ShadowLooper.idleMainLooper()
            return token
        }

        override fun consumePurchase(purchaseToken: String, callback: (BillingResult, String) -> Unit) {
            consumeCallbacks.addLast(purchaseToken to callback)
        }

        fun deliverConsume(code: Int = BillingClient.BillingResponseCode.OK): String {
            val (token, cb) = consumeCallbacks.removeFirst()
            cb(BillingResult.newBuilder().setResponseCode(code).build(), token)
            ShadowLooper.idleMainLooper()
            return token
        }
    }

    private inner class BillingFixture(
        existingActivity: MainActivity? = null,
        configurePrefs: (android.content.SharedPreferences) -> Unit = {},
    ) {
        val controller: ActivityController<MainActivity>? = if (existingActivity == null) {
            Robolectric.buildActivity(MainActivity::class.java).create().also { controllers.add(it) }
        } else null
        val activity: MainActivity = existingActivity ?: controller!!.get()
        val prefs = activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
        val proEvents = mutableListOf<JSONObject>()
        val supportEvents = mutableListOf<JSONObject>()
        val gateway = FakePlayGateway()
        val billing: RapierBilling

        init {
            if (existingActivity == null) {
                ReflectionHelpers.getField<RapierBilling>(activity, "billing").destroy()
            }
            configurePrefs(prefs)
            billing = RapierBilling(
                activity = activity,
                gatewayFactory = { listener -> gateway.also { it.listener = listener } },
                eventSink = { name, detail ->
                    val copy = JSONObject(detail.toString())
                    if (name == "pro.changed") proEvents.add(copy)
                    else if (name == "support.changed") supportEvents.add(copy)
                },
            )
            ReflectionHelpers.setField(activity, "billing", billing)
            billing.onHostStateChanged(resumed = true, focused = true)
        }

        fun assertValidReceipt(receipt: JSONObject): ProStateSnapshot {
            assertEquals(EXPECTED_KEYS, receipt.keys().asSequence().toSet())
            assertEquals(BuildConfig.NATIVE_APP, receipt.getString("app"))
            assertEquals(BuildConfig.PRO_PRODUCT_ID, receipt.getString("product"))
            val rev = receipt.getLong("revision")
            assertTrue("revision must be non-negative", rev >= 0L)
            val state = receipt.getString("state")
            val ownership = receipt.getString("ownership")
            val message = receipt.getString("message")
            assertTrue("unexpected state: $state", state in VALID_STATES)
            assertTrue("unexpected ownership: $ownership", ownership in VALID_OWNERSHIPS)
            return ProStateSnapshot(BuildConfig.NATIVE_APP, BuildConfig.PRO_PRODUCT_ID, rev, state, ownership, message)
        }

        fun assertAllEventsReplayCleanly(): ProStateSnapshot {
            var reduced = ProStateSnapshot(
                BuildConfig.NATIVE_APP,
                BuildConfig.PRO_PRODUCT_ID,
                0L,
                RapierProducts.PRO_STATE_LOCKED,
                RapierProducts.PRO_OWNERSHIP_UNKNOWN,
                "",
            )
            var lastRaw: JSONObject? = null
            for (event in proEvents) {
                val snap = assertValidReceipt(event)
                if (snap.revision == reduced.revision) {
                    if (lastRaw != null) {
                        assertEquals(lastRaw.toString(), event.toString())
                    }
                } else {
                    assertTrue("revision went backward: ${snap.revision} <= ${reduced.revision}", snap.revision > reduced.revision)
                    val next = reduceSharedProState(reduced, event)
                    assertNotSame("shared reducer rejected emitted receipt: $event", reduced, next)
                    reduced = next
                }
                lastRaw = event
            }
            return reduced
        }
    }

    @Test
    fun initialFreshReceiptMatchesSixKeyContractAndStableRevision() {
        val f = BillingFixture()
        val first = f.assertValidReceipt(f.billing.state())
        assertEquals(0L, first.revision)
        assertEquals(RapierProducts.PRO_STATE_LOCKED, first.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_UNKNOWN, first.ownership)
        assertEquals("", first.message)
        assertFalse(f.billing.entitled())

        val second = f.assertValidReceipt(f.billing.state())
        assertEquals(first, second)
    }

    @Test
    fun boughtCheckoutGrantsOwnedAcknowledgesOnceAndBlocksSecondPurchase() {
        val f = BillingFixture()
        val start = f.assertValidReceipt(f.billing.purchase())
        ShadowLooper.idleMainLooper()
        assertEquals(RapierProducts.PRO_STATE_PURCHASING, start.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_UNKNOWN, start.ownership)
        assertTrue(start.revision > 0L)

        f.gateway.deliverInventory(emptyList())
        f.gateway.deliverCatalog()
        assertEquals(1, f.gateway.launchCount)
        assertEquals(listOf(BuildConfig.PRO_PRODUCT_ID to "offer-pro"), f.gateway.launchedProducts)

        f.gateway.deliverUpdate(listOf(playPurchase("tok-bought-1", acknowledged = false)))
        assertTrue(f.billing.entitled())
        assertEquals(1, f.gateway.ackCallbacks.size)
        assertEquals("tok-bought-1", f.gateway.deliverAck(BillingClient.BillingResponseCode.OK))

        val settled = f.assertValidReceipt(f.billing.state())
        assertEquals(RapierProducts.PRO_STATE_UNLOCKED, settled.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_OWNED, settled.ownership)
        assertEquals("", settled.message)

        val refused = f.assertValidReceipt(f.billing.purchase())
        assertEquals(settled.revision, refused.revision)
        assertEquals(1, f.gateway.launchCount)

        val replayed = f.assertAllEventsReplayCleanly()
        assertEquals(RapierProducts.PRO_STATE_UNLOCKED, replayed.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_OWNED, replayed.ownership)
    }

    @Test
    fun cancelledCheckoutSettlesToLockedAbsentAndPermitsRetry() {
        val f = BillingFixture()
        f.billing.purchase()
        ShadowLooper.idleMainLooper()
        f.gateway.deliverInventory(emptyList())
        f.gateway.deliverCatalog()
        assertEquals(1, f.gateway.launchCount)

        f.gateway.deliverUpdate(null, BillingClient.BillingResponseCode.USER_CANCELED)
        val afterCancel = f.assertValidReceipt(f.billing.state())
        assertEquals(RapierProducts.PRO_STATE_LOCKED, afterCancel.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_ABSENT, afterCancel.ownership)
        assertEquals("", afterCancel.message)
        assertFalse(f.billing.entitled())

        val retry = f.assertValidReceipt(f.billing.purchase())
        ShadowLooper.idleMainLooper()
        assertEquals(RapierProducts.PRO_STATE_PURCHASING, retry.state)
        assertTrue(retry.revision > afterCancel.revision)
        f.gateway.deliverInventory(emptyList())
        f.gateway.deliverCatalog()
        assertEquals(2, f.gateway.launchCount)
        f.assertAllEventsReplayCleanly()
    }

    @Test
    fun pendingPurchasePersistsAcrossProcessRestartOfflineReturnAndResolvesOnFreshAnswer() {
        val first = BillingFixture()
        first.billing.purchase()
        ShadowLooper.idleMainLooper()
        first.gateway.deliverInventory(emptyList())
        first.gateway.deliverCatalog()
        first.gateway.deliverUpdate(listOf(playPurchase("tok-pending-1", pending = true)))

        val pendingSnap = first.assertValidReceipt(first.billing.state())
        assertEquals(RapierProducts.PRO_STATE_PENDING, pendingSnap.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_UNKNOWN, pendingSnap.ownership)
        assertFalse(first.billing.entitled())
        assertTrue(first.prefs.getBoolean(RapierState.PRO_PENDING, false))
        first.billing.destroy()

        RapierBilling.resetAcknowledgementsForTest()
        val restarted = BillingFixture(existingActivity = first.activity)
        restarted.gateway.connectResponseCode = BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE
        val coldSnap = restarted.assertValidReceipt(restarted.billing.state())
        assertEquals(1L, coldSnap.revision)
        assertEquals(RapierProducts.PRO_STATE_PENDING, coldSnap.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_UNKNOWN, coldSnap.ownership)

        val refused = restarted.assertValidReceipt(restarted.billing.purchase())
        assertEquals(coldSnap.revision, refused.revision)
        assertEquals(0, restarted.gateway.connectCount)

        restarted.billing.onPageReady()
        ShadowLooper.idleMainLooper()
        ShadowLooper.runUiThreadTasksIncludingDelayedTasks()
        val afterOffline = restarted.assertValidReceipt(restarted.billing.state())
        assertEquals(RapierProducts.PRO_STATE_PENDING, afterOffline.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_UNKNOWN, afterOffline.ownership)

        restarted.gateway.connectResponseCode = BillingClient.BillingResponseCode.OK
        restarted.billing.restore()
        ShadowLooper.idleMainLooper()
        restarted.gateway.deliverInventory(emptyList())
        val cleared = restarted.assertValidReceipt(restarted.billing.state())
        assertEquals(RapierProducts.PRO_STATE_LOCKED, cleared.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_ABSENT, cleared.ownership)
        assertFalse(restarted.prefs.getBoolean(RapierState.PRO_PENDING, false))

        restarted.billing.purchase()
        ShadowLooper.idleMainLooper()
        restarted.gateway.deliverInventory(emptyList())
        restarted.gateway.deliverCatalog()
        restarted.gateway.deliverUpdate(listOf(playPurchase("tok-pending-2", pending = true)))
        assertEquals(RapierProducts.PRO_STATE_PENDING, restarted.billing.state().getString("state"))

        restarted.gateway.deliverUpdate(listOf(playPurchase("tok-pending-2", pending = false, acknowledged = false)))
        restarted.gateway.deliverAck(BillingClient.BillingResponseCode.OK)
        val unlocked = restarted.assertValidReceipt(restarted.billing.state())
        assertEquals(RapierProducts.PRO_STATE_UNLOCKED, unlocked.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_OWNED, unlocked.ownership)
        assertTrue(restarted.billing.entitled())
        restarted.assertAllEventsReplayCleanly()
    }

    @Test
    fun offlineCachedEntitlementUnlocksColdStartAndSurvivesPlayOutage() {
        val f = BillingFixture { prefs ->
            prefs.edit().putBoolean(RapierState.PRO_ENTITLED, true).commit()
        }
        f.gateway.connectResponseCode = BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE

        val cold = f.assertValidReceipt(f.billing.state())
        assertEquals(1L, cold.revision)
        assertEquals(RapierProducts.PRO_STATE_UNLOCKED, cold.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_OWNED, cold.ownership)
        assertTrue(f.billing.entitled())

        f.billing.onPageReady()
        ShadowLooper.idleMainLooper()
        ShadowLooper.runUiThreadTasksIncludingDelayedTasks()
        val afterOfflineConnect = f.assertValidReceipt(f.billing.state())
        assertEquals(RapierProducts.PRO_STATE_UNLOCKED, afterOfflineConnect.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_OWNED, afterOfflineConnect.ownership)
        assertTrue(f.billing.entitled())

        f.gateway.connectResponseCode = BillingClient.BillingResponseCode.OK
        f.billing.restore()
        ShadowLooper.idleMainLooper()
        f.gateway.deliverInventory(emptyList(), BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE)
        val afterFailedRestore = f.assertValidReceipt(f.billing.state())
        assertEquals(RapierProducts.PRO_STATE_UNLOCKED, afterFailedRestore.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_OWNED, afterFailedRestore.ownership)
        assertTrue(f.billing.entitled())
        f.assertAllEventsReplayCleanly()
    }

    @Test
    fun restoreUnlocksConfirmedOwnerAndAuthoritativeEmptyQueryRevokesRefundedPurchase() {
        val f = BillingFixture()
        val checking = f.assertValidReceipt(f.billing.restore())
        ShadowLooper.idleMainLooper()
        assertEquals(RapierProducts.PRO_STATE_CHECKING, checking.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_UNKNOWN, checking.ownership)

        f.gateway.deliverInventory(listOf(playPurchase("tok-restored-1", acknowledged = true)))
        val restored = f.assertValidReceipt(f.billing.state())
        assertEquals(RapierProducts.PRO_STATE_UNLOCKED, restored.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_OWNED, restored.ownership)
        assertEquals("${BuildConfig.PRO_PRODUCT_NAME} restored.", restored.message)
        assertTrue(f.billing.entitled())
        assertEquals(0, f.gateway.ackCallbacks.size)

        f.billing.onPageReady()
        ShadowLooper.idleMainLooper()
        ShadowLooper.runUiThreadTasksIncludingDelayedTasks()
        f.gateway.deliverInventory(listOf(playPurchase("tok-restored-1", acknowledged = true)))

        val recheck = f.assertValidReceipt(f.billing.refresh())
        assertEquals(RapierProducts.PRO_STATE_CHECKING, recheck.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_OWNED, recheck.ownership)
        assertTrue(f.billing.entitled())

        ShadowLooper.idleMainLooper()
        f.gateway.deliverInventory(emptyList(), BillingClient.BillingResponseCode.OK)
        val revoked = f.assertValidReceipt(f.billing.state())
        assertEquals(RapierProducts.PRO_STATE_LOCKED, revoked.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_ABSENT, revoked.ownership)
        assertFalse(f.billing.entitled())
        f.assertAllEventsReplayCleanly()
    }

    @Test
    fun reviewAccessSurvivesAuthoritativeEmptyPlayQuery() {
        val f = BillingFixture { prefs ->
            prefs.edit().putBoolean(RapierState.REVIEW_ACCESS, true).commit()
        }
        val initial = f.assertValidReceipt(f.billing.state())
        assertEquals(RapierProducts.PRO_STATE_UNLOCKED, initial.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_OWNED, initial.ownership)

        f.billing.restore()
        ShadowLooper.idleMainLooper()
        f.gateway.deliverInventory(emptyList(), BillingClient.BillingResponseCode.OK)

        val afterEmpty = f.assertValidReceipt(f.billing.state())
        assertEquals(RapierProducts.PRO_STATE_UNLOCKED, afterEmpty.state)
        assertEquals(RapierProducts.PRO_OWNERSHIP_OWNED, afterEmpty.ownership)
        assertTrue(f.billing.entitled())
    }

    @Test
    fun singleFlightRefusesConcurrentActionsWithoutAdvancingRevision() {
        val f = BillingFixture()
        f.gateway.holdConnection = true
        val first = f.assertValidReceipt(f.billing.purchase())
        ShadowLooper.idleMainLooper()
        assertEquals(RapierProducts.PRO_STATE_PURCHASING, first.state)

        val dupBuy = f.assertValidReceipt(f.billing.purchase())
        val dupRestore = f.assertValidReceipt(f.billing.restore())
        val dupRefresh = f.assertValidReceipt(f.billing.refresh())
        assertEquals(first.revision, dupBuy.revision)
        assertEquals(first.revision, dupRestore.revision)
        assertEquals(first.revision, dupRefresh.revision)
        assertEquals(1, f.gateway.connectCount)

        f.gateway.finishHeldConnection(BillingClient.BillingResponseCode.OK)
        ShadowLooper.idleMainLooper()
        assertEquals(1, f.gateway.ownershipCallbacks.size)
        f.gateway.deliverInventory(emptyList())
        assertEquals(1, f.gateway.catalogCallbacks.size)
        f.gateway.deliverCatalog()
        assertEquals(1, f.gateway.launchCount)
    }

    @Test
    fun acknowledgementRetainsRetryRefusesActiveAndCompletedDuplicatesAndIgnoresDisconnectedCallbacks() {
        val f = BillingFixture()
        f.billing.purchase()
        ShadowLooper.idleMainLooper()
        f.gateway.deliverInventory(emptyList())
        f.gateway.deliverCatalog()

        val unacked = playPurchase("tok-ack-1", acknowledged = false)
        f.gateway.deliverUpdate(listOf(unacked))
        assertEquals(1, f.gateway.ackCallbacks.size)
        val firstAttempt = f.gateway.ackCallbacks.first()

        f.gateway.deliverUpdate(listOf(unacked))
        assertEquals(1, f.gateway.ackCallbacks.size)

        f.gateway.disconnect()
        ShadowLooper.idleMainLooper()
        assertEquals("tok-ack-1", f.prefs.getString(RapierState.PRO_ACK_PENDING_TOKEN, null))

        firstAttempt.second(billingResult(BillingClient.BillingResponseCode.OK))
        ShadowLooper.idleMainLooper()
        assertEquals("tok-ack-1", f.prefs.getString(RapierState.PRO_ACK_PENDING_TOKEN, null))
        assertNull(f.prefs.getString(RapierState.PRO_ACKNOWLEDGED_TOKEN, null))

        f.gateway.ackCallbacks.clear()
        f.gateway.connectResponseCode = BillingClient.BillingResponseCode.OK
        ShadowLooper.idleMainLooper(2_500, TimeUnit.MILLISECONDS)
        assertEquals(1, f.gateway.ownershipCallbacks.size)
        f.gateway.deliverInventory(listOf(unacked))
        assertEquals(1, f.gateway.ackCallbacks.size)

        f.gateway.deliverAck(BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE)
        assertTrue(f.billing.entitled())
        assertEquals("tok-ack-1", f.prefs.getString(RapierState.PRO_ACK_PENDING_TOKEN, null))

        ShadowLooper.idleMainLooper(4_500, TimeUnit.MILLISECONDS)
        f.gateway.deliverInventory(listOf(unacked))
        assertEquals(1, f.gateway.ackCallbacks.size)
        f.gateway.deliverAck(BillingClient.BillingResponseCode.OK)
        assertNull(f.prefs.getString(RapierState.PRO_ACK_PENDING_TOKEN, null))
        assertEquals("tok-ack-1", f.prefs.getString(RapierState.PRO_ACKNOWLEDGED_TOKEN, null))

        f.gateway.deliverUpdate(listOf(unacked))
        assertEquals(0, f.gateway.ackCallbacks.size)
        f.assertAllEventsReplayCleanly()
    }

    @Test
    fun wrongProductsBlankTokensAmbiguousOffersAndSupportPurchasesNeverGrantOrMutatePro() {
        assertNull(
            selectSingleOrdinaryOffer(
                listOf(
                    RawOfferCandidate("tok-1", null, isRental = false, isPreorder = false),
                    RawOfferCandidate("tok-2", null, isRental = false, isPreorder = false),
                )
            )
        )
        assertNull(
            selectSingleOrdinaryOffer(
                listOf(RawOfferCandidate("tok-discount", "intro-offer", isRental = false, isPreorder = false))
            )
        )
        assertNull(
            selectSingleOrdinaryOffer(
                listOf(RawOfferCandidate("tok-rental", null, isRental = true, isPreorder = false))
            )
        )
        assertEquals(
            "tok-clean",
            selectSingleOrdinaryOffer(
                listOf(RawOfferCandidate("tok-clean", null, isRental = false, isPreorder = false))
            )
        )

        val f = BillingFixture()
        f.billing.onPageReady()
        ShadowLooper.idleMainLooper()
        ShadowLooper.runUiThreadTasksIncludingDelayedTasks()
        while (f.gateway.ownershipCallbacks.isNotEmpty()) f.gateway.deliverInventory(emptyList())
        while (f.gateway.catalogCallbacks.isNotEmpty()) f.gateway.deliverCatalog()
        val before = f.assertValidReceipt(f.billing.state())
        assertEquals(RapierProducts.PRO_STATE_LOCKED, before.state)
        f.gateway.deliverUpdate(
            listOf(
                playPurchase("tok-foreign", products = listOf("example_other_app_pro")),
                playPurchase("tok-bundle", products = listOf(BuildConfig.PRO_PRODUCT_ID, RapierProducts.SUPPORT_PRODUCT_IDS.first())),
                playPurchase("", products = listOf(BuildConfig.PRO_PRODUCT_ID)),
            )
        )
        assertFalse(f.billing.entitled())
        val unchanged = f.assertValidReceipt(f.billing.state())
        assertEquals(before.revision, unchanged.revision)
        assertEquals(RapierProducts.PRO_STATE_LOCKED, unchanged.state)

        if (BuildConfig.NATIVE_APP == "rapier") {
            f.billing.supportPurchase(RapierProducts.SUPPORT_PRODUCT_IDS.first())
            ShadowLooper.idleMainLooper()
            f.gateway.deliverInventory(emptyList())
            f.gateway.deliverCatalog(listOf(RapierProducts.SUPPORT_PRODUCT_IDS.first() to "offer-support"))
            assertEquals(listOf(RapierProducts.SUPPORT_PRODUCT_IDS.first() to "offer-support"), f.gateway.launchedProducts)
            f.gateway.deliverUpdate(listOf(playPurchase("tok-sup-1", products = listOf(RapierProducts.SUPPORT_PRODUCT_IDS.first()))))
            assertEquals("tok-sup-1", f.gateway.deliverConsume(BillingClient.BillingResponseCode.OK))

            val afterSupport = f.assertValidReceipt(f.billing.state())
            assertEquals(RapierProducts.PRO_STATE_LOCKED, afterSupport.state)
            assertEquals(RapierProducts.PRO_OWNERSHIP_ABSENT, afterSupport.ownership)
            assertFalse(f.billing.entitled())
        }
        f.assertAllEventsReplayCleanly()
    }

    companion object {
        private val EXPECTED_KEYS = setOf("app", "product", "revision", "state", "ownership", "message")
        private val VALID_STATES = setOf(
            RapierProducts.PRO_STATE_LOCKED,
            RapierProducts.PRO_STATE_CHECKING,
            RapierProducts.PRO_STATE_PURCHASING,
            RapierProducts.PRO_STATE_PENDING,
            RapierProducts.PRO_STATE_UNLOCKED,
            RapierProducts.PRO_STATE_UNAVAILABLE,
        )
        private val VALID_OWNERSHIPS = setOf(
            RapierProducts.PRO_OWNERSHIP_OWNED,
            RapierProducts.PRO_OWNERSHIP_ABSENT,
            RapierProducts.PRO_OWNERSHIP_UNKNOWN,
        )
    }
}
