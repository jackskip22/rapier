package app.rapier

import android.content.SharedPreferences
import android.os.Handler
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PlayStore
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase

private const val PRO = BuildConfig.PRO_PRODUCT_ID
private const val OTHER_PRO = BillingFixture.OTHER_PRO_PRODUCT_ID
private val SUPPORT = RapierProducts.SUPPORT_PRODUCT_IDS.toList()
private var checks = 0

private fun verify(name: String, condition: Boolean) {
    check(condition) { name }
    checks++
}

private fun receipt(product: String, token: String, state: Int = Purchase.PurchaseState.PURCHASED) =
    Purchase(listOf(product), token, state)

private class Session(val play: PlayStore, val prefs: SharedPreferences = SharedPreferences()) {
    val activity = MainActivity(prefs)
    val billing: RapierBilling
    init {
        BillingClient.play = play
        billing = RapierBilling(activity)
        play.hostPaused = { billing.onHostStateChanged(resumed = false, focused = false) }
        play.hostReturned = { billing.onHostStateChanged(resumed = true, focused = true) }
    }
    fun ready() { billing.onHostStateChanged(resumed = true, focused = true); billing.onPageReady(); Handler.drain(); Handler.advance(1_200) }
    fun buy(product: String) { billing.supportPurchase(product); Handler.drain() }
    fun refresh() { billing.refresh(); Handler.drain() }
}

private fun fresh(vararg owned: Purchase): Session {
    Handler.reset()
    NotesWidgetState.changes = 0
    val store = PlayStore()
    for (id in SUPPORT + listOf(PRO, OTHER_PRO)) store.products[id] = ProductDetails(id)
    for (purchase in owned) store.purchases[purchase.purchaseToken] = purchase
    return Session(store).also { it.ready() }
}

private fun declaredProductsAndRepeatedPurchase() {
    val s = fresh()
    val initialPrefs = s.prefs.values.toMap()
    verify("the empty Play query records only an absent pending Pro purchase",
        initialPrefs == mapOf(RapierState.PRO_PENDING to false))
    val products = s.billing.supportState().getJSONArray("products")
    verify("the shipped Support product IDs are declared", (0 until products.length()).map(products::getString) == SUPPORT)
    for (invalid in listOf(PRO, "support_other", " support_small", "")) {
        s.buy(invalid)
        verify("an undeclared support product cannot charge: $invalid", s.play.checkout == null)
    }
    for (product in SUPPORT) {
        s.buy(product)
        verify("the selected declared product reaches Play", s.play.checkout == product)
        s.billing.purchase()
        s.billing.supportPurchase(SUPPORT.last())
        Handler.drain()
        verify("another tap cannot replace an open checkout", s.play.checkout == product)
        val first = "$product-first"
        s.play.deliver(receipt(product, first)); Handler.drain()
        verify("Play consumed the completed support receipt", first in s.play.consumed)
        verify("support does not acknowledge a Pro receipt", s.play.acknowledged.isEmpty())
        verify("support grants no entitlement or new stored ledger", !s.billing.entitled() && s.prefs.values == initialPrefs)
        verify("a consumed receipt has no unfinished confirmation", !s.billing.supportState().getBoolean("consumptionPending"))
        s.buy(product)
        verify("the same size can be bought again", s.play.checkout == product)
        val second = "$product-second"
        s.play.deliver(receipt(product, second)); Handler.drain()
        verify("a repeated purchase consumes its own new token", second in s.play.consumed)
    }
    s.buy(SUPPORT.first()); s.play.cancel(); Handler.drain()
    verify("cancel leaves no pending purchase", !s.billing.supportState().getBoolean("purchasePending"))
    s.buy(SUPPORT.last())
    verify("checkout opens after cancel", s.play.checkout == SUPPORT.last())
    s.play.cancel(); Handler.drain()
}

private fun pendingReceiptsAndRestart() {
    val pending = receipt(SUPPORT[1], "pending", Purchase.PurchaseState.PENDING)
    val s = fresh(pending)
    verify("pending support remains unconsumed", s.play.consumed.isEmpty() && s.billing.supportState().getBoolean("purchasePending"))
    s.buy(SUPPORT[1])
    verify("the same pending payment is not charged again", s.play.checkout == null)
    verify("pending support cannot unlock Pro", !s.billing.entitled())
    s.billing.destroy()
    val restarted = Session(s.play, s.prefs); restarted.ready()
    verify("Play restores pending support after process death", restarted.billing.supportState().getBoolean("purchasePending"))
    s.play.deliver(receipt(SUPPORT[1], "pending")); Handler.drain()
    verify("a restored pending receipt consumes after confirmation", "pending" in s.play.consumed)
    verify("confirmation clears the pending state", !restarted.billing.supportState().getBoolean("purchasePending"))

    val canceled = fresh(receipt(SUPPORT[0], "pending-cancel", Purchase.PurchaseState.PENDING))
    canceled.play.purchases.clear(); canceled.refresh()
    verify("an authoritative canceled payment clears pending", !canceled.billing.supportState().getBoolean("purchasePending"))
    canceled.buy(SUPPORT[0])
    verify("the canceled size is buyable", canceled.play.checkout == SUPPORT[0])
}

private fun consumptionFailuresAndRecovery() {
    val s = fresh()
    s.play.consumptionResults.add(BillingClient.BillingResponseCode.NETWORK_ERROR)
    s.play.deliver(receipt(SUPPORT[0], "network")); Handler.drain()
    verify("failed consumption retains the outstanding receipt", "network" in s.play.purchases && s.billing.supportState().getBoolean("consumptionPending"))
    Handler.advance(2_000)
    verify("the scheduled ownership retry consumes the receipt", "network" in s.play.consumed)
    verify("retry never grants Pro", !s.billing.entitled())

    val thrown = fresh()
    thrown.play.throwConsumption = true
    thrown.play.deliver(receipt(SUPPORT[2], "throw")); Handler.drain()
    verify("a thrown consume call retains the receipt", "throw" in thrown.play.purchases && thrown.billing.supportState().getBoolean("consumptionPending"))
    thrown.play.throwConsumption = false; thrown.refresh()
    verify("the next foreground query retries a thrown consume call", "throw" in thrown.play.consumed)

    val restart = fresh()
    val beforeSupport = restart.prefs.values.toMap()
    verify("recovery starts with only an absent pending Pro purchase",
        beforeSupport == mapOf(RapierState.PRO_PENDING to false))
    restart.play.consumptionResults.add(BillingClient.BillingResponseCode.SERVICE_DISCONNECTED)
    restart.play.deliver(receipt(SUPPORT[1], "restart")); Handler.drain()
    restart.billing.destroy()
    val nextVersion = Session(restart.play, restart.prefs); nextVersion.ready()
    verify("restart or update recovers an unconsumed purchase without a local receipt ledger", "restart" in restart.play.consumed)
    verify("recovery does not persist support as entitlement or a new ledger",
        !nextVersion.billing.entitled() && nextVersion.prefs.values == beforeSupport)

    val already = fresh()
    already.play.consumptionResults.add(BillingClient.BillingResponseCode.ITEM_NOT_OWNED)
    already.play.deliver(receipt(SUPPORT[0], "already-consumed")); Handler.drain()
    already.play.purchases.remove("already-consumed")
    Handler.advance(2_000)
    verify("ITEM_NOT_OWNED is reconciled by a fresh ownership query", !already.billing.supportState().getBoolean("consumptionPending"))

    val interrupted = fresh()
    interrupted.play.deferConsumption = true
    interrupted.play.deliver(receipt(SUPPORT[2], "interrupted")); Handler.drain()
    interrupted.billing.destroy()
    interrupted.play.deferConsumption = false
    val newActivity = Session(interrupted.play, interrupted.prefs); newActivity.ready()
    interrupted.play.consumptionCallbacks.toList().forEach { it() }; Handler.drain()
    verify("a new owner completes an interrupted consume call", "interrupted" in interrupted.play.consumed && !newActivity.billing.supportState().getBoolean("consumptionPending"))
    verify("a stale consumption callback cannot grant entitlement", !newActivity.billing.entitled())

    val mismatch = fresh()
    mismatch.play.consumedTokenResult = "another-token"
    mismatch.play.deliver(receipt(SUPPORT[0], "expected-token")); Handler.drain()
    verify("a response for another token is not accepted as confirmation", mismatch.billing.supportState().getBoolean("consumptionPending"))
    mismatch.play.consumedTokenResult = null; Handler.advance(2_000)
    verify("the next ownership query reconciles the mismatched callback", !mismatch.billing.supportState().getBoolean("consumptionPending"))

    val disconnected = fresh()
    disconnected.play.deferConsumption = true
    disconnected.play.deliver(receipt(SUPPORT[0], "disconnected")); Handler.drain()
    BillingClient.latest!!.disconnect(); Handler.drain()
    disconnected.play.deferConsumption = false; Handler.advance(2_000)
    disconnected.play.consumptionCallbacks.toList().forEach { it() }; Handler.drain()
    verify("a lost connection retries an outstanding receipt and ignores its stale response", "disconnected" in disconnected.play.consumed && !disconnected.billing.supportState().getBoolean("consumptionPending"))

    val duplicated = fresh()
    val repeated = receipt(SUPPORT[0], "duplicate")
    duplicated.play.deliver(repeated); Handler.drain()
    duplicated.play.deliver(repeated); Handler.drain()
    verify("duplicate delivery cannot revive a consumed payment", !duplicated.billing.supportState().getBoolean("consumptionPending"))
    duplicated.play.purchases.remove("duplicate")
    duplicated.buy(SUPPORT[0])
    duplicated.play.listener!!.onPurchasesUpdated(BillingResult(BillingClient.BillingResponseCode.OK), listOf(repeated))
    Handler.drain()
    verify("a duplicate old receipt cannot release a newer checkout for the same product", duplicated.billing.supportState().getString("billingStatus") == "launching")
    for ((label, odd) in listOf(
        "a receipt with no token" to Purchase(listOf(SUPPORT[0]), ""),
        "a receipt for two products" to Purchase(listOf(SUPPORT[0], SUPPORT[1]), "two-products"),
        "a receipt in no state" to Purchase(listOf(SUPPORT[0]), "no-state", Purchase.PurchaseState.UNSPECIFIED_STATE),
    )) {
        duplicated.play.listener!!.onPurchasesUpdated(BillingResult(BillingClient.BillingResponseCode.OK), listOf(odd))
        Handler.drain()
        verify("$label cannot release the open checkout", duplicated.billing.supportState().getString("billingStatus") == "launching")
    }
    duplicated.play.listener!!.onPurchasesUpdated(BillingResult(BillingClient.BillingResponseCode.OK), listOf(receipt(SUPPORT[0], "fresh-pending", Purchase.PurchaseState.PENDING)))
    Handler.drain()
    verify("a fresh pending receipt releases the checkout", duplicated.billing.supportState().getString("billingStatus") != "launching")
}

private fun proAndSupportAreSeparate() {
    val pendingPro = receipt(PRO, "pro-pending", Purchase.PurchaseState.PENDING)
    val s = fresh(pendingPro)
    s.play.deliver(receipt(SUPPORT[0], "support-with-pending-pro")); Handler.drain()
    val pendingState = s.billing.state()
    verify("the Pro receipt keeps its exact current schema and product owner",
        pendingState.keySet() == setOf("app", "product", "revision", "state", "ownership", "message") &&
            pendingState.getString("app") == RapierProducts.APP_ID &&
            pendingState.getString("product") == PRO && pendingState.getLong("revision") >= 0L &&
            pendingState.get("message") is String)
    verify("an unrelated support callback keeps Pro pending without ownership",
        pendingState.getString("state") == RapierProducts.PRO_STATE_PENDING &&
            pendingState.getString("ownership") == RapierProducts.PRO_OWNERSHIP_UNKNOWN)
    verify("support does not consume or unlock pending Pro", "pro-pending" !in s.play.consumed && !s.billing.entitled())
    s.play.deliver(receipt(PRO, "pro-pending")); Handler.drain()
    verify("completed Pro remains a lifetime entitlement", s.billing.entitled() && "pro-pending" in s.play.acknowledged)
    verify("Pro is never consumed", "pro-pending" !in s.play.consumed)
    s.play.deliver(receipt(SUPPORT[2], "support-with-owned-pro")); Handler.drain()
    s.billing.restore(); Handler.drain()
    verify("Support and Restore preserve purchased Pro", s.billing.entitled() && "pro-pending" in s.play.purchases)
    s.play.ownershipResult = BillingClient.BillingResponseCode.NETWORK_ERROR; s.refresh()
    verify("an offline ownership query retains confirmed Pro", s.billing.entitled())
    s.play.ownershipResult = BillingClient.BillingResponseCode.OK
    s.play.purchases.remove("pro-pending"); s.refresh()
    verify("an authoritative refund still revokes purchased Pro", !s.billing.entitled())

    val review = fresh()
    review.prefs.values[RapierState.REVIEW_ACCESS] = true
    review.play.deliver(receipt(SUPPORT[0], "support-with-review")); Handler.drain(); review.refresh()
    verify("Support and an empty Pro query preserve the review grant", review.billing.entitled() && !review.prefs.getBoolean(RapierState.PRO_ENTITLED, false))

    val mixed = fresh()
    mixed.play.deliver(Purchase(listOf(PRO, SUPPORT[0]), "mixed")); Handler.drain()
    verify("a receipt containing Pro is never consumed as Support", "mixed" !in mixed.play.consumed)
    mixed.play.deliver(receipt("undeclared", "unknown")); Handler.drain()
    verify("an unknown product is not consumed", "unknown" !in mixed.play.consumed)

    val stale = fresh()
    stale.play.deferOwnership = true; stale.refresh()
    stale.play.deliver(receipt(PRO, "newer-pro")); Handler.drain()
    stale.play.ownershipCallbacks.toList().forEach { it() }; Handler.drain()
    verify("an older ownership answer cannot revoke a newer Play purchase", stale.billing.entitled())
}

private fun ownedSupportAndCheckoutFailures() {
    val missed = fresh()
    missed.buy(SUPPORT[1])
    missed.play.checkout = null
    missed.play.purchases["missed-callback"] = receipt(SUPPORT[1], "missed-callback")
    missed.play.hostReturned!!.invoke()
    missed.refresh()
    verify("foreground ownership recovers a purchase whose checkout callback was missed", "missed-callback" in missed.play.consumed)
    missed.buy(SUPPORT[1])
    verify("recovery releases the completed checkout for a later explicit purchase", missed.play.checkout == SUPPORT[1])

    val owned = fresh()
    owned.play.purchases["unconsumed"] = receipt(SUPPORT[0], "unconsumed")
    owned.buy(SUPPORT[0])
    verify("preflight consumes restored Support before any second charge", "unconsumed" in owned.play.consumed && owned.play.checkout == null)
    owned.buy(SUPPORT[0])
    verify("a new explicit action can repeat the restored purchase", owned.play.checkout == SUPPORT[0])
    owned.play.purchases["owned-after-query"] = receipt(SUPPORT[0], "owned-after-query")
    owned.play.checkout = null
    owned.play.hostReturned!!.invoke()
    owned.play.listener!!.onPurchasesUpdated(BillingResult(BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED), null)
    Handler.drain()
    verify("ITEM_ALREADY_OWNED retrieves and consumes Support without another checkout", "owned-after-query" in owned.play.consumed && owned.play.checkout == null)

    val queryFailure = fresh()
    queryFailure.play.ownershipResult = BillingClient.BillingResponseCode.NETWORK_ERROR
    queryFailure.buy(SUPPORT[1])
    verify("failed ownership cannot start a potentially duplicate charge", queryFailure.play.checkout == null)
    queryFailure.play.ownershipResult = BillingClient.BillingResponseCode.OK; queryFailure.buy(SUPPORT[1])
    verify("a new action retries ownership safely", queryFailure.play.checkout == SUPPORT[1])

    for (boundary in listOf("catalog", "launch")) {
        val failed = fresh()
        if (boundary == "catalog") failed.play.throwCatalog = true else failed.play.throwLaunch = true
        failed.buy(SUPPORT[0])
        verify("a thrown $boundary call leaves no checkout", failed.play.checkout == null)
        failed.play.throwCatalog = false; failed.play.throwLaunch = false; failed.buy(SUPPORT[0])
        verify("a thrown $boundary call can be retried", failed.play.checkout == SUPPORT[0])
    }
    val unconfigured = fresh()
    unconfigured.play.products.remove(SUPPORT[2]); unconfigured.buy(SUPPORT[2])
    verify("an unavailable product cannot start checkout", unconfigured.play.checkout == null)
    unconfigured.play.products[SUPPORT[2]] = ProductDetails(SUPPORT[2], listOf(
        ProductDetails.OneTimePurchaseOfferDetails(), ProductDetails.OneTimePurchaseOfferDetails("other-buy"),
    ))
    unconfigured.buy(SUPPORT[2])
    verify("ambiguous buy options cannot silently choose a charge", unconfigured.play.checkout == null)
}

private fun checkoutReturnAndLostCallbacks() {
    val lost = fresh()
    lost.buy(SUPPORT[0])
    lost.play.checkout = null
    lost.billing.onHostStateChanged(resumed = true, focused = false); lost.refresh()
    lost.buy(SUPPORT[1]); lost.billing.purchase(); Handler.drain()
    verify("a resumed Activity without focus cannot admit a second checkout", lost.play.requestedCheckouts == listOf(SUPPORT[0]))
    lost.billing.onHostStateChanged(resumed = true, focused = true); Handler.drain()
    lost.buy(SUPPORT[1])
    verify("a fresh query after focused return recovers a lost cancellation", lost.play.requestedCheckouts == listOf(SUPPORT[0], SUPPORT[1]))

    val pro = fresh()
    pro.billing.purchase(); Handler.drain()
    pro.play.checkout = null; pro.play.hostReturned!!.invoke(); Handler.drain()
    pro.billing.purchase(); Handler.drain()
    verify("a lost Pro cancellation also permits a later explicit checkout", pro.play.requestedCheckouts == listOf(PRO, PRO))

    val open = fresh()
    open.buy(SUPPORT[0]); open.refresh()
    open.buy(SUPPORT[1]); open.billing.purchase(); Handler.drain()
    verify("an ordinary empty query cannot release an open Play sheet", open.play.requestedCheckouts == listOf(SUPPORT[0]))

    val focus = fresh()
    focus.play.hostPaused = null
    focus.buy(SUPPORT[0])
    focus.billing.onHostStateChanged(resumed = true, focused = false)
    focus.billing.onHostStateChanged(resumed = true, focused = true); focus.refresh()
    focus.buy(SUPPORT[1])
    verify("focus loss alone cannot turn an empty query into checkout completion", focus.play.requestedCheckouts == listOf(SUPPORT[0]))

    val failed = fresh()
    failed.buy(SUPPORT[0]); failed.play.checkout = null
    failed.play.ownershipResult = BillingClient.BillingResponseCode.NETWORK_ERROR
    failed.play.hostReturned!!.invoke(); Handler.drain(); failed.buy(SUPPORT[1])
    verify("a failed return query cannot admit a potentially duplicate payment", failed.play.requestedCheckouts == listOf(SUPPORT[0]))
    failed.play.ownershipResult = BillingClient.BillingResponseCode.OK; failed.refresh(); failed.buy(SUPPORT[1])
    verify("a later successful foreground query completes return recovery", failed.play.requestedCheckouts == listOf(SUPPORT[0], SUPPORT[1]))

    val paid = fresh()
    paid.buy(SUPPORT[0])
    val confirmed = receipt(SUPPORT[0], "paid-before-return")
    paid.play.purchases[confirmed.purchaseToken] = confirmed
    paid.play.listener!!.onPurchasesUpdated(BillingResult(BillingClient.BillingResponseCode.OK), listOf(confirmed)); Handler.drain()
    verify("a receipt is consumed while the purchase Activity is still in front", confirmed.purchaseToken in paid.play.consumed)
    paid.buy(SUPPORT[1])
    verify("a consumed receipt alone cannot release an open checkout", paid.play.requestedCheckouts == listOf(SUPPORT[0]))
    paid.play.checkout = null; paid.play.hostReturned!!.invoke(); Handler.drain(); paid.buy(SUPPORT[1])
    verify("return reconciliation permits the next contribution after consumption", paid.play.requestedCheckouts == listOf(SUPPORT[0], SUPPORT[1]))

    val delayed = fresh()
    delayed.buy(SUPPORT[0]); delayed.play.checkout = null; delayed.play.hostReturned!!.invoke(); Handler.drain()
    delayed.buy(SUPPORT[0])
    for (code in listOf(BillingClient.BillingResponseCode.USER_CANCELED, BillingClient.BillingResponseCode.OK,
        BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED, BillingClient.BillingResponseCode.ERROR)) {
        delayed.play.listener!!.onPurchasesUpdated(BillingResult(code), null); Handler.drain()
        delayed.buy(SUPPORT[2]); delayed.billing.purchase(); Handler.drain()
        verify("an old checkout response $code cannot release the newer Play sheet", delayed.play.requestedCheckouts == listOf(SUPPORT[0], SUPPORT[0]))
    }
    val oldReceipt = receipt(SUPPORT[0], "delayed-earlier-purchase")
    delayed.play.purchases[oldReceipt.purchaseToken] = oldReceipt
    delayed.play.listener!!.onPurchasesUpdated(BillingResult(BillingClient.BillingResponseCode.OK), listOf(oldReceipt)); Handler.drain()
    delayed.buy(SUPPORT[2])
    verify("a late matching product receipt cannot release a newer checkout", delayed.play.requestedCheckouts == listOf(SUPPORT[0], SUPPORT[0]) && oldReceipt.purchaseToken in delayed.play.consumed)

    val stale = fresh()
    stale.buy(SUPPORT[0]); stale.play.checkout = null; stale.play.deferOwnership = true
    stale.play.hostReturned!!.invoke(); Handler.drain()
    val earlierReturn = stale.play.ownershipCallbacks.removeAt(0)
    stale.billing.onHostStateChanged(resumed = true, focused = false)
    earlierReturn(); Handler.drain(); stale.buy(SUPPORT[1])
    verify("an answer from before focus was lost cannot release checkout", stale.play.requestedCheckouts == listOf(SUPPORT[0]))
    stale.billing.onHostStateChanged(resumed = true, focused = true); Handler.drain()
    stale.play.deferOwnership = false; stale.play.ownershipCallbacks.removeAt(0)(); Handler.drain()
    stale.buy(SUPPORT[1]); earlierReturn(); Handler.drain(); stale.buy(SUPPORT[2])
    verify("an earlier return answer cannot release a newer checkout generation", stale.play.requestedCheckouts == listOf(SUPPORT[0], SUPPORT[1]))

    val updated = fresh()
    updated.buy(SUPPORT[0]); updated.play.checkout = null; updated.play.deferOwnership = true
    updated.play.hostReturned!!.invoke(); Handler.drain()
    val beforeUpdate = updated.play.ownershipCallbacks.removeAt(0)
    updated.play.listener!!.onPurchasesUpdated(BillingResult(BillingClient.BillingResponseCode.OK), listOf(receipt("unrelated", "unrelated-update"))); Handler.drain()
    beforeUpdate(); Handler.drain()
    updated.play.deferOwnership = false; updated.play.ownershipCallbacks.removeAt(0)(); Handler.drain(); updated.buy(SUPPORT[1])
    verify("an unrelated update replaces the return query it invalidated", updated.play.requestedCheckouts == listOf(SUPPORT[0], SUPPORT[1]))

    val disconnected = fresh()
    disconnected.buy(SUPPORT[0]); disconnected.play.checkout = null; disconnected.play.deferOwnership = true
    disconnected.play.hostReturned!!.invoke(); Handler.drain()
    val beforeDisconnect = disconnected.play.ownershipCallbacks.removeAt(0)
    BillingClient.latest!!.disconnect(); Handler.drain(); beforeDisconnect(); Handler.drain()
    disconnected.buy(SUPPORT[1])
    verify("a pre-disconnect ownership answer cannot release checkout", disconnected.play.requestedCheckouts == listOf(SUPPORT[0]))
    disconnected.play.deferOwnership = false; disconnected.refresh(); disconnected.buy(SUPPORT[1])
    verify("reconnection supplies fresh ownership for return recovery", disconnected.play.requestedCheckouts == listOf(SUPPORT[0], SUPPORT[1]))

    val departed = fresh()
    departed.play.deferCatalog = true; departed.buy(SUPPORT[0])
    departed.play.catalogCallbacks.removeAt(0)()
    departed.billing.onHostStateChanged(resumed = false, focused = false); Handler.drain()
    verify("a queued catalog result cannot open checkout after Activity pause", departed.play.requestedCheckouts.isEmpty())
    departed.play.deferCatalog = false; departed.play.hostReturned!!.invoke(); Handler.drain(); departed.buy(SUPPORT[0])
    verify("returning after an abandoned catalog query leaves a fresh purchase usable", departed.play.requestedCheckouts == listOf(SUPPORT[0]))
}

private fun flavorProPurchaseStates() {
    val foreign = fresh(receipt(OTHER_PRO, "another-app"))
    foreign.billing.restore(); Handler.drain()
    verify("another app's purchase cannot grant this flavor", !foreign.billing.entitled() && foreign.play.acknowledgementRequests.isEmpty())
    foreign.billing.purchase(); Handler.drain()
    verify("the flavor queries and buys only its own product", foreign.play.queriedProducts == listOf(PRO) && foreign.play.requestedCheckouts == listOf(PRO))
    foreign.play.cancel(); Handler.drain()
    verify("a canceled checkout cannot grant this flavor", !foreign.billing.entitled())

    val s = fresh()
    s.play.deferOwnership = true
    s.billing.purchase(); Handler.drain()
    s.billing.purchase(); s.billing.restore(); Handler.drain()
    verify("a second Buy cannot duplicate an ownership preflight", s.play.ownershipCallbacks.size == 1 && s.play.requestedCheckouts.isEmpty())
    s.play.deferCatalog = true
    s.play.deferOwnership = false
    s.play.ownershipCallbacks.removeAt(0)(); Handler.drain()
    s.billing.purchase(); s.billing.restore(); Handler.drain()
    verify("a second Buy cannot duplicate a catalog preflight", s.play.catalogCallbacks.size == 1 && s.play.queriedProducts == listOf(PRO))
    s.play.catalogCallbacks.removeAt(0)(); Handler.drain()
    s.billing.purchase(); s.billing.restore(); s.refresh(); Handler.drain()
    verify("Buy and Restore cannot replace the open Pro checkout", s.play.requestedCheckouts == listOf(PRO) && !s.billing.entitled())

    val pending = receipt(PRO, "flavor-pending", Purchase.PurchaseState.PENDING)
    s.play.deliver(pending); Handler.drain()
    s.billing.purchase(); Handler.drain()
    verify("pending Pro cannot unlock, acknowledge or open another checkout", !s.billing.entitled() && (s.billing.state().getString("state") == RapierProducts.PRO_STATE_PENDING) &&
        s.play.acknowledgementRequests.isEmpty() && s.play.requestedCheckouts == listOf(PRO))
    s.billing.destroy()
    s.play.ownershipResult = BillingClient.BillingResponseCode.NETWORK_ERROR
    val pendingRestart = Session(s.play, s.prefs); pendingRestart.ready()
    pendingRestart.billing.purchase(); Handler.drain()
    verify("offline restart of pending Pro cannot unlock or open a checkout", !pendingRestart.billing.entitled() && s.play.requestedCheckouts == listOf(PRO))
    s.play.ownershipResult = BillingClient.BillingResponseCode.OK
    pendingRestart.refresh()
    verify("fresh pending ownership after restart remains locked", !pendingRestart.billing.entitled() && (pendingRestart.billing.state().getString("state") == RapierProducts.PRO_STATE_PENDING))

    s.play.deferAcknowledgement = true
    val confirmed = receipt(PRO, pending.purchaseToken)
    s.play.deliver(confirmed); Handler.drain()
    verify("confirmed Pro is retained before acknowledgement", pendingRestart.billing.entitled() && s.prefs.getBoolean(RapierState.PRO_ENTITLED, false) &&
        s.play.acknowledgementRequests == listOf(confirmed.purchaseToken) && s.play.acknowledged.isEmpty())
    s.play.deliver(confirmed); Handler.drain()
    pendingRestart.billing.restore(); Handler.drain()
    verify("a repeated confirmed receipt cannot duplicate an in-flight acknowledgement", s.play.acknowledgementRequests == listOf(confirmed.purchaseToken))
    s.play.acknowledgementCallbacks.removeAt(0)(); Handler.drain()
    s.play.deferAcknowledgement = false
    pendingRestart.refresh()
    verify("acknowledged Pro is never consumed or acknowledged twice", s.play.acknowledgementRequests == listOf(confirmed.purchaseToken) &&
        confirmed.purchaseToken in s.play.acknowledged && confirmed.purchaseToken !in s.play.consumed)

    pendingRestart.billing.destroy()
    s.play.ownershipResult = BillingClient.BillingResponseCode.NETWORK_ERROR
    val ownerRestart = Session(s.play, s.prefs); ownerRestart.ready()
    verify("an offline restart retains this flavor's confirmed owner", ownerRestart.billing.entitled())
    s.play.listener!!.onPurchasesUpdated(BillingResult(BillingClient.BillingResponseCode.OK), listOf(receipt(OTHER_PRO, "foreign-update")))
    Handler.drain()
    verify("an unrelated update cannot revoke a confirmed owner", ownerRestart.billing.entitled())
    s.play.ownershipResult = BillingClient.BillingResponseCode.OK
    s.play.purchases.clear()
    s.play.deferOwnership = true
    ownerRestart.refresh()
    val oldEmpty = s.play.ownershipCallbacks.removeAt(0)
    s.play.deliver(receipt(PRO, "newer-confirmation")); Handler.drain()
    oldEmpty(); Handler.drain()
    verify("a delayed empty read cannot revoke newer purchase evidence", ownerRestart.billing.entitled())
    s.play.deferOwnership = false
    s.play.purchases.clear()
    ownerRestart.refresh()
    verify("fresh authoritative revocation clears the retained purchase", !ownerRestart.billing.entitled() && !s.prefs.getBoolean(RapierState.PRO_ENTITLED, false))
    verify("the complete Pro journey never queries the other app's product", s.play.queriedProducts.all { it == PRO })
    if (BuildConfig.NATIVE_APP == "watercolor") verify("Watercolor purchase and revocation never initialize Notes widgets", NotesWidgetState.changes == 0)

    val canceled = fresh(receipt(PRO, "pending-canceled", Purchase.PurchaseState.PENDING))
    canceled.billing.destroy()
    val canceledRestart = Session(canceled.play, canceled.prefs); canceledRestart.ready()
    canceled.play.purchases.clear(); canceledRestart.refresh()
    verify("authoritative cancellation after restart clears pending without granting Pro", !canceledRestart.billing.entitled() &&
        canceledRestart.billing.state().getString("state") != RapierProducts.PRO_STATE_PENDING && canceled.play.acknowledgementRequests.isEmpty())
    canceledRestart.billing.purchase(); Handler.drain()
    verify("canceled pending Pro permits a fresh explicit purchase", canceled.play.requestedCheckouts == listOf(PRO))

    val storage = fresh()
    storage.prefs.refuseCommit = true
    storage.play.deliver(receipt(PRO, "storage-full")); Handler.drain()
    verify("a purchase that cannot be retained is not unlocked or acknowledged", !storage.billing.entitled() && storage.play.acknowledgementRequests.isEmpty())
    storage.prefs.refuseCommit = false
    storage.refresh()
    verify("fresh ownership recovers a failed entitlement write before acknowledging", storage.billing.entitled() && storage.play.acknowledgementRequests == listOf("storage-full"))

    val retry = fresh()
    retry.play.acknowledgementResults.add(BillingClient.BillingResponseCode.NETWORK_ERROR)
    retry.play.deliver(receipt(PRO, "ack-retry")); Handler.drain()
    verify("failed acknowledgement keeps confirmed Pro", retry.billing.entitled() && retry.play.acknowledgementRequests == listOf("ack-retry") && retry.play.acknowledged.isEmpty())
    retry.refresh()
    verify("acknowledgement retries after a fresh ownership read", retry.billing.entitled() && retry.play.acknowledgementRequests == listOf("ack-retry", "ack-retry") && "ack-retry" in retry.play.acknowledged)
}

private fun watercolorHasNoSupportProducts() {
    val s = fresh(*SUPPORT.map { receipt(it, "foreign-$it") }.toTypedArray())
    verify("Watercolor offers no Rapier support products", !s.billing.supportState().getBoolean("available") && s.billing.supportState().getJSONArray("products").length() == 0)
    for (product in SUPPORT) s.buy(product)
    verify("Watercolor cannot query or purchase Rapier support products", s.play.queriedProducts.isEmpty() && s.play.requestedCheckouts.isEmpty())
    s.refresh()
    verify("Rapier support receipts are neither consumed nor acknowledged by Watercolor", s.play.consumed.isEmpty() && s.play.acknowledgementRequests.isEmpty())
    verify("Rapier support receipts cannot unlock Watercolor", !s.billing.entitled())
}

fun main() {
    if (BuildConfig.NATIVE_APP == "rapier") {
        declaredProductsAndRepeatedPurchase()
        pendingReceiptsAndRestart()
        consumptionFailuresAndRecovery()
        proAndSupportAreSeparate()
        ownedSupportAndCheckoutFailures()
        checkoutReturnAndLostCallbacks()
    } else watercolorHasNoSupportProducts()
    flavorProPurchaseStates()
    println("PASS support-billing native: $checks checks")
}
