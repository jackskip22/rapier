package app.rapier

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.ConsumeParams
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams

internal data class RawOfferCandidate(
    val offerToken: String?,
    val offerId: String?,
    val isRental: Boolean,
    val isPreorder: Boolean,
)

internal fun selectSingleOrdinaryOffer(candidates: List<RawOfferCandidate>): String? =
    candidates.filter {
        !it.offerToken.isNullOrBlank() &&
            !it.isRental &&
            !it.isPreorder &&
            it.offerId.isNullOrBlank()
    }.singleOrNull()?.offerToken

internal data class PlayCatalogProduct(
    val productId: String,
    val offerToken: String?,
    val launch: (Activity, String) -> BillingResult,
)

internal interface PlayBillingGateway {
    val isReady: Boolean
    fun startConnection(listener: BillingClientStateListener)
    fun endConnection()
    fun queryPurchases(callback: (BillingResult, List<Purchase>) -> Unit)
    fun queryProduct(productId: String, callback: (BillingResult, List<PlayCatalogProduct>) -> Unit)
    fun acknowledgePurchase(purchaseToken: String, callback: (BillingResult) -> Unit)
    fun consumePurchase(purchaseToken: String, callback: (BillingResult, String) -> Unit)
}

private class RealPlayBillingGateway(
    context: Context,
    listener: PurchasesUpdatedListener,
) : PlayBillingGateway {
    private val client: BillingClient = BillingClient.newBuilder(context)
        .setListener(listener)
        .enablePendingPurchases(
            PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()
        )
        .enableAutoServiceReconnection()
        .build()

    override val isReady: Boolean get() = client.isReady

    override fun startConnection(listener: BillingClientStateListener) {
        client.startConnection(listener)
    }

    override fun endConnection() {
        client.endConnection()
    }

    override fun queryPurchases(callback: (BillingResult, List<Purchase>) -> Unit) {
        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.INAPP)
            .build()
        client.queryPurchasesAsync(params, callback)
    }

    override fun queryProduct(productId: String, callback: (BillingResult, List<PlayCatalogProduct>) -> Unit) {
        val product = QueryProductDetailsParams.Product.newBuilder()
            .setProductId(productId)
            .setProductType(BillingClient.ProductType.INAPP)
            .build()
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(listOf(product))
            .build()
        client.queryProductDetailsAsync(params) { result, queryResult ->
            val items = queryResult.productDetailsList.map { details ->
                PlayCatalogProduct(
                    productId = details.productId,
                    offerToken = selectPurchaseOfferToken(details),
                    launch = { activity, token ->
                        val productParams = BillingFlowParams.ProductDetailsParams.newBuilder()
                            .setProductDetails(details)
                            .setOfferToken(token)
                            .build()
                        val flowParams = BillingFlowParams.newBuilder()
                            .setProductDetailsParamsList(listOf(productParams))
                            .build()
                        client.launchBillingFlow(activity, flowParams)
                    },
                )
            }
            callback(result, items)
        }
    }

    override fun acknowledgePurchase(purchaseToken: String, callback: (BillingResult) -> Unit) {
        val params = AcknowledgePurchaseParams.newBuilder()
            .setPurchaseToken(purchaseToken)
            .build()
        client.acknowledgePurchase(params, callback)
    }

    override fun consumePurchase(purchaseToken: String, callback: (BillingResult, String) -> Unit) {
        val params = ConsumeParams.newBuilder()
            .setPurchaseToken(purchaseToken)
            .build()
        client.consumeAsync(params, callback)
    }

    private fun selectPurchaseOfferToken(details: ProductDetails): String? {
        val offers = details.oneTimePurchaseOfferDetailsList
            ?: details.oneTimePurchaseOfferDetails?.let(::listOf)
            ?: emptyList()
        return selectSingleOrdinaryOffer(
            offers.map {
                RawOfferCandidate(
                    offerToken = it.offerToken,
                    offerId = it.offerId,
                    isRental = it.rentalDetails != null,
                    isPreorder = it.preorderDetails != null,
                )
            }
        )
    }
}

internal class RapierBilling(
    private val activity: MainActivity,
    private val gatewayFactory: (PurchasesUpdatedListener) -> PlayBillingGateway = { listener ->
        RealPlayBillingGateway(activity.applicationContext, listener)
    },
    private val eventSink: (String, org.json.JSONObject) -> Unit = { name, detail ->
        activity.postHostEvent(name, detail)
    },
) : PurchasesUpdatedListener {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val prefs by lazy {
        activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
    }
    private val billingClientDelegate = lazy { gatewayFactory(this) }
    private val billingClient: PlayBillingGateway by billingClientDelegate
    private var billingStartAt = 0L
    private var billingStartScheduled = false
    private var pageReady = false
    @Volatile private var destroyed = false
    val syncEntitlement by lazy { RapierSyncEntitlement(activity) { !destroyed && entitled() } }

    @Volatile private var billingStatus = "connecting"
    @Volatile private var purchasePending = false
    @Volatile private var acknowledgementPending = false
    private var acknowledgementPendingToken = ""
    private var activeAcknowledgementToken = ""
    private var acknowledgementGeneration = 0L
    private var acknowledgementRetryCount = 0
    private var acknowledgementRetryScheduled = false

    private var proOwnership = RapierProducts.PRO_OWNERSHIP_UNKNOWN
    private var proChecking = false
    private var proUnavailable = false
    private var proMessage = ""
    private var proRevision = 0L
    private var publishedState = RapierProducts.PRO_STATE_LOCKED
    private var publishedOwnership = RapierProducts.PRO_OWNERSHIP_UNKNOWN
    private var publishedMessage = ""

    private var billingConnecting = false
    private var requestedProduct: String? = null
    private var checkoutProduct: String? = null
    private var checkoutGeneration = 0L
    private var checkoutSawPause = false
    private var hostResumed = false
    private var hostFocused = false
    private var hostStateGeneration = 0L
    private data class ReturnedCheckout(val checkout: Long, val hostState: Long)
    private var restoreWhenReady = false
    private var catalogQueryGeneration = 0L
    private var ownershipQueryGeneration = 0L
    private var billingConnectionGeneration = 0L
    private var supportProduct = ""
    private val pendingSupportProducts = mutableSetOf<String>()
    private val supportPurchases = mutableMapOf<String, String>()
    private val supportConsumptionAttempts = mutableMapOf<String, Long>()
    private val consumedSupportTokens = mutableSetOf<String>()
    private var supportConsumptionGeneration = 0L
    private var supportRetryCount = 0
    private var supportRetryScheduled = false

    init {
        restorePersistedProState()
    }

    private fun restorePersistedProState() {
        val unlocked = entitled()
        val persistedAck = prefs.safeString(RapierState.PRO_ACK_PENDING_TOKEN).orEmpty()
        val completedAck = prefs.safeString(RapierState.PRO_ACKNOWLEDGED_TOKEN).orEmpty()
        if (completedAck.isNotBlank()) completedAcknowledgements.add(completedAck)
        if (persistedAck.isNotBlank() && persistedAck !in completedAcknowledgements) {
            acknowledgementPendingToken = persistedAck
            acknowledgementPending = true
        }
        if (unlocked) {
            proOwnership = RapierProducts.PRO_OWNERSHIP_OWNED
            purchasePending = false
        } else if (prefs.safeBoolean(RapierState.PRO_PENDING)) {
            purchasePending = true
            proOwnership = RapierProducts.PRO_OWNERSHIP_UNKNOWN
        }
    }

    fun onPageReady() {
        mainHandler.post {
            if (destroyed) return@post
            if (!pageReady) {
                pageReady = true
                billingStartAt = android.os.SystemClock.uptimeMillis() + BILLING_START_DELAY_MS
                scheduleBillingConnection()
            }
            dispatchPro()
            dispatchSupport()
        }
    }

    fun state(): org.json.JSONObject = proStateJson()
    fun purchase(): org.json.JSONObject = beginProAction(restore = false)

    fun restore(): org.json.JSONObject = beginProAction(restore = true)

    fun supportState(): org.json.JSONObject = supportStateJson()

    fun supportPurchase(productId: String): org.json.JSONObject {
        if (productId !in SUPPORT_PRODUCT_IDS) return dispatchSupport("Choose a support size.")
        if (destroyed || requestedProduct != null || checkoutProduct != null || restoreWhenReady || proChecking) {
            return supportStateJson()
        }
        supportProduct = productId
        requestedProduct = productId
        supportRetryCount = 0
        billingStatus = "checking"
        val state = dispatchSupport()
        mainHandler.post {
            if (destroyed) return@post
            if (billingClient.isReady) queryOwnedPurchases(showRestoreResult = false, proInitiated = false)
            else connectBilling(force = true, proInitiated = false)
        }
        return state
    }

    private fun proCheckoutActive(): Boolean =
        requestedProduct == PRO_PRODUCT_ID || checkoutProduct == PRO_PRODUCT_ID

    private fun beginProAction(restore: Boolean): org.json.JSONObject {
        if (destroyed || requestedProduct != null || checkoutProduct != null || restoreWhenReady || proChecking) {
            return proStateJson()
        }
        if (!restore && (entitled() || purchasePending)) {
            return proStateJson()
        }
        acknowledgementRetryCount = 0
        proUnavailable = false
        proMessage = ""
        restoreWhenReady = restore
        requestedProduct = if (restore) null else PRO_PRODUCT_ID
        proChecking = restore
        billingStatus = "checking"
        val state = dispatchPro("")
        mainHandler.post {
            if (destroyed) return@post
            if (billingClient.isReady) {
                queryOwnedPurchases(showRestoreResult = restore, proInitiated = true)
            } else {
                connectBilling(force = true, proInitiated = true)
            }
        }
        return state
    }

    fun refresh(): org.json.JSONObject {
        val returningFromCheckout = returnedCheckout() != null
        if (destroyed) return proStateJson()
        if (!returningFromCheckout && (requestedProduct != null || checkoutProduct != null || restoreWhenReady || proChecking)) {
            return proStateJson()
        }
        if (pageReady && billingClientDelegate.isInitialized() && billingClient.isReady && !returningFromCheckout) {
            proChecking = true
            proUnavailable = false
            proMessage = ""
        }
        mainHandler.post {
            if (destroyed || !pageReady) return@post
            supportRetryCount = 0
            acknowledgementRetryCount = 0
            if (!billingClientDelegate.isInitialized()) {
                scheduleBillingConnection()
                return@post
            }
            if (billingClient.isReady) refreshCatalogAndOwnership(showRestoreResult = false)
            else connectBilling(force = false, proInitiated = false)
        }
        return dispatchPro()
    }

    fun onHostStateChanged(resumed: Boolean, focused: Boolean) {
        if (destroyed) return
        val wasForeground = hostResumed && hostFocused
        if (hostResumed != resumed || hostFocused != focused) hostStateGeneration += 1
        hostResumed = resumed
        hostFocused = focused
        if (checkoutProduct != null && !resumed) checkoutSawPause = true
        if (!wasForeground && returnedCheckout() != null) refresh()
    }

    private fun returnedCheckout(): ReturnedCheckout? =
        if (checkoutProduct != null && checkoutSawPause && hostResumed && hostFocused) {
            ReturnedCheckout(checkoutGeneration, hostStateGeneration)
        } else null

    override fun onPurchasesUpdated(billingResult: BillingResult, purchases: List<Purchase>?) {
        mainHandler.post {
            if (destroyed) return@post
            handlePurchasesUpdated(billingResult, purchases)
        }
    }

    private fun handlePurchasesUpdated(billingResult: BillingResult, purchases: List<Purchase>?) {
        val checkout = checkoutProduct
        when (billingResult.responseCode) {
            BillingClient.BillingResponseCode.OK -> {
                if (purchases.isNullOrEmpty()) {
                    if (checkout == PRO_PRODUCT_ID) {
                        checkoutProduct = null
                        checkoutSawPause = false
                    }
                    queryOwnedPurchases(showRestoreResult = false, proInitiated = checkout == PRO_PRODUCT_ID)
                } else {
                    ownershipQueryGeneration += 1
                    proChecking = false
                    if (checkout != null && purchases.any { releasesCheckout(it, checkout) }) {
                        checkoutProduct = null
                        checkoutSawPause = false
                    }
                    processPurchases(purchases, authoritative = false, restoreResult = false)
                    if (requestedProduct != null || restoreWhenReady || returnedCheckout() != null) {
                        queryOwnedPurchases(
                            showRestoreResult = restoreWhenReady,
                            proInitiated = requestedProduct == PRO_PRODUCT_ID || restoreWhenReady || checkout == PRO_PRODUCT_ID,
                        )
                    }
                }
            }
            BillingClient.BillingResponseCode.USER_CANCELED -> {
                val returned = returnedCheckout()
                checkoutProduct = null
                checkoutSawPause = false
                if (checkout == PRO_PRODUCT_ID) {
                    requestedProduct = null
                    proChecking = false
                    proUnavailable = false
                    proMessage = ""
                }
                billingStatus = "ready"
                dispatchPro(if (checkout == PRO_PRODUCT_ID) "" else proMessage)
                dispatchSupport()
                if (returned != null) queryOwnedPurchases(showRestoreResult = false, proInitiated = checkout == PRO_PRODUCT_ID)
            }
            BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> {
                checkoutProduct = null
                checkoutSawPause = false
                if (checkout == PRO_PRODUCT_ID) requestedProduct = null
                queryOwnedPurchases(showRestoreResult = checkout == PRO_PRODUCT_ID, proInitiated = checkout == PRO_PRODUCT_ID)
            }
            else -> {
                val returned = returnedCheckout()
                checkoutProduct = null
                checkoutSawPause = false
                if (checkout == PRO_PRODUCT_ID) {
                    requestedProduct = null
                    proChecking = false
                    proUnavailable = !entitled() && !purchasePending
                }
                billingStatus = when (billingResult.responseCode) {
                    BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE,
                    BillingClient.BillingResponseCode.SERVICE_DISCONNECTED,
                    BillingClient.BillingResponseCode.NETWORK_ERROR -> "unavailable"
                    else -> "ready"
                }
                dispatchPurchase(checkout, friendlyBillingError(billingResult, checkout))
                if (returned != null) queryOwnedPurchases(showRestoreResult = false, proInitiated = checkout == PRO_PRODUCT_ID)
            }
        }
    }

    private fun scheduleBillingConnection() {
        if (destroyed || !pageReady || billingStartScheduled) return
        billingStartScheduled = true
        val delay = (billingStartAt - android.os.SystemClock.uptimeMillis()).coerceAtLeast(0L)
        mainHandler.postDelayed({
            billingStartScheduled = false
            if (!destroyed) connectBilling(force = false, proInitiated = false)
        }, delay)
    }

    private fun connectBilling(force: Boolean = false, proInitiated: Boolean = false) {
        if (destroyed || (!force && !pageReady)) return
        if (!force && android.os.SystemClock.uptimeMillis() < billingStartAt) {
            scheduleBillingConnection()
            return
        }
        if (billingClient.isReady) {
            refreshCatalogAndOwnership(showRestoreResult = restoreWhenReady)
            return
        }
        if (billingConnecting) {
            if (proInitiated) dispatchPro()
            return
        }
        billingConnecting = true
        val generation = ++billingConnectionGeneration
        billingStatus = "connecting"
        if (proInitiated && requestedProduct != PRO_PRODUCT_ID) {
            proChecking = true
        }
        dispatchPro()
        dispatchSupport()
        try {
            billingClient.startConnection(object : BillingClientStateListener {
                override fun onBillingSetupFinished(result: BillingResult) {
                    mainHandler.post {
                        if (destroyed || generation != billingConnectionGeneration) return@post
                        billingConnecting = false
                        if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                            refreshCatalogAndOwnership(showRestoreResult = restoreWhenReady)
                        } else {
                            billingStatus = "unavailable"
                            val product = requestedProduct
                            val hadProAction = product == PRO_PRODUCT_ID || restoreWhenReady || proChecking
                            val hadSupportAction = product in SUPPORT_PRODUCT_IDS
                            requestedProduct = null
                            restoreWhenReady = false
                            proChecking = false
                            if (hadProAction && !entitled() && !purchasePending) {
                                proUnavailable = true
                            }
                            if (hadProAction) {
                                dispatchPro(friendlyBillingError(result, PRO_PRODUCT_ID))
                            } else {
                                dispatchPro()
                            }
                            if (hadSupportAction) {
                                dispatchSupport(friendlyBillingError(result, product))
                            } else {
                                dispatchSupport()
                            }
                            scheduleAcknowledgementRetry()
                            scheduleSupportRetry()
                        }
                    }
                }

                override fun onBillingServiceDisconnected() {
                    mainHandler.post {
                        if (destroyed || generation != billingConnectionGeneration) return@post
                        billingConnecting = false
                        ownershipQueryGeneration += 1
                        catalogQueryGeneration += 1
                        proChecking = false
                        acknowledgementGeneration += 1
                        if (activeAcknowledgementToken.isNotBlank()) {
                            activeAcknowledgements.remove(activeAcknowledgementToken)
                            activeAcknowledgementToken = ""
                        }
                        acknowledgementPending = acknowledgementPendingToken.isNotBlank()
                        supportConsumptionAttempts.clear()
                        billingStatus = "disconnected"
                        if (requestedProduct == PRO_PRODUCT_ID) {
                            requestedProduct = null
                            if (!entitled() && !purchasePending) proUnavailable = true
                            dispatchPro("Google Play is temporarily unavailable. Try again when you are online.")
                        } else if (restoreWhenReady) {
                            restoreWhenReady = false
                            if (!entitled() && !purchasePending) proUnavailable = true
                            dispatchPro("Google Play is temporarily unavailable. Try again when you are online.")
                        } else {
                            dispatchPro()
                        }
                        if (requestedProduct in SUPPORT_PRODUCT_IDS) {
                            val supportId = requestedProduct
                            requestedProduct = null
                            dispatchSupport(
                                friendlyBillingError(
                                    BillingResult.newBuilder()
                                        .setResponseCode(BillingClient.BillingResponseCode.SERVICE_DISCONNECTED)
                                        .build(),
                                    supportId,
                                )
                            )
                        } else {
                            dispatchSupport()
                        }
                        scheduleAcknowledgementRetry()
                        scheduleSupportRetry()
                    }
                }
            })
        } catch (error: Throwable) {
            billingConnecting = false
            proChecking = false
            billingStatus = "unavailable"
            Log.w("RapierBilling", "billing connection could not start (${error.javaClass.simpleName})")
            val product = requestedProduct
            val hadProAction = product == PRO_PRODUCT_ID || restoreWhenReady
            val hadSupportAction = product in SUPPORT_PRODUCT_IDS
            requestedProduct = null
            restoreWhenReady = false
            if (hadProAction && !entitled() && !purchasePending) proUnavailable = true
            dispatchPro(if (hadProAction) "Google Play is temporarily unavailable. Try again shortly." else proMessage)
            dispatchSupport(if (hadSupportAction) "Google Play is temporarily unavailable. Try again shortly." else "")
            scheduleAcknowledgementRetry()
            scheduleSupportRetry()
        }
    }

    private fun refreshCatalogAndOwnership(showRestoreResult: Boolean) {
        billingStatus = "checking"
        if (requestedProduct !in SUPPORT_PRODUCT_IDS && requestedProduct != PRO_PRODUCT_ID && checkoutProduct == null) {
            proChecking = true
        }
        dispatchPro()
        dispatchSupport()
        queryOwnedPurchases(showRestoreResult, proInitiated = requestedProduct !in SUPPORT_PRODUCT_IDS)
    }

    private fun queryProductAndLaunch(productId: String) {
        if (!billingClient.isReady) {
            connectBilling(force = true, proInitiated = productId == PRO_PRODUCT_ID)
            return
        }
        val generation = ++catalogQueryGeneration
        billingStatus = "checking"
        dispatchPro()
        dispatchSupport()
        try {
            billingClient.queryProduct(productId) { result, items ->
                mainHandler.post {
                    if (destroyed || generation != catalogQueryGeneration || requestedProduct != productId) return@post
                    if (result.responseCode != BillingClient.BillingResponseCode.OK) {
                        requestedProduct = null
                        proChecking = false
                        if (productId == PRO_PRODUCT_ID && !entitled() && !purchasePending) {
                            proUnavailable = true
                        }
                        billingStatus = if (result.responseCode == BillingClient.BillingResponseCode.SERVICE_DISCONNECTED) {
                            "disconnected"
                        } else {
                            "unavailable"
                        }
                        dispatchPurchase(productId, friendlyBillingError(result, productId))
                        return@post
                    }
                    val matching = items.filter { it.productId == productId }
                    val item = matching.singleOrNull()
                    val offerToken = item?.offerToken
                    if (item == null || offerToken.isNullOrBlank()) {
                        requestedProduct = null
                        proChecking = false
                        if (productId == PRO_PRODUCT_ID && !entitled() && !purchasePending) {
                            proUnavailable = true
                        }
                        billingStatus = "ready"
                        val problem = if (matching.size > 1 || (item != null && offerToken.isNullOrBlank())) {
                            "${productName(productId)} is not configured correctly in Google Play."
                        } else {
                            "${productName(productId)} is not available yet."
                        }
                        dispatchPurchase(productId, problem)
                        return@post
                    }
                    launchBillingFlow(item, offerToken)
                }
            }
        } catch (error: Throwable) {
            if (destroyed || generation != catalogQueryGeneration || requestedProduct != productId) return
            requestedProduct = null
            proChecking = false
            if (productId == PRO_PRODUCT_ID && !entitled() && !purchasePending) {
                proUnavailable = true
            }
            Log.w("RapierBilling", "purchase product query could not start (${error.javaClass.simpleName})")
            billingStatus = "unavailable"
            dispatchPurchase(productId, "Google Play is temporarily unavailable. Try again shortly.")
        }
    }

    private fun launchBillingFlow(
        item: PlayCatalogProduct,
        offerToken: String,
    ) {
        val productId = item.productId
        requestedProduct = null
        proChecking = false
        if (!hostResumed || !hostFocused) {
            billingStatus = "ready"
            dispatchPurchase(productId, "")
            return
        }
        if (offerToken.isBlank()) {
            if (productId == PRO_PRODUCT_ID && !entitled() && !purchasePending) {
                proUnavailable = true
            }
            billingStatus = "ready"
            dispatchPurchase(productId, "${productName(productId)} is not configured correctly in Google Play.")
            return
        }
        billingStatus = "launching"
        checkoutGeneration += 1
        checkoutSawPause = false
        checkoutProduct = productId
        dispatchPro()
        dispatchSupport()
        val result = try {
            item.launch(activity, offerToken)
        } catch (error: Throwable) {
            Log.w("RapierBilling", "checkout could not start (${error.javaClass.simpleName})")
            billingStatus = "unavailable"
            checkoutProduct = null
            if (productId == PRO_PRODUCT_ID && !entitled() && !purchasePending) {
                proUnavailable = true
            }
            dispatchPurchase(productId, "Google Play checkout couldn't open. Try again shortly.")
            return
        }
        if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            checkoutProduct = null
            billingStatus = when (result.responseCode) {
                BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE,
                BillingClient.BillingResponseCode.SERVICE_DISCONNECTED,
                BillingClient.BillingResponseCode.NETWORK_ERROR -> "unavailable"
                else -> "ready"
            }
            if (result.responseCode == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
                queryOwnedPurchases(showRestoreResult = productId == PRO_PRODUCT_ID, proInitiated = productId == PRO_PRODUCT_ID)
            } else {
                if (productId == PRO_PRODUCT_ID &&
                    result.responseCode != BillingClient.BillingResponseCode.USER_CANCELED &&
                    !entitled() && !purchasePending
                ) {
                    proUnavailable = true
                }
                dispatchPurchase(
                    productId,
                    if (result.responseCode == BillingClient.BillingResponseCode.USER_CANCELED) "" else friendlyBillingError(result, productId),
                )
            }
        }
    }

    private fun queryOwnedPurchases(showRestoreResult: Boolean, proInitiated: Boolean = true) {
        if (!billingClient.isReady) {
            if (showRestoreResult) restoreWhenReady = true
            connectBilling(
                force = showRestoreResult || requestedProduct != null || supportPurchases.isNotEmpty() || acknowledgementPending,
                proInitiated = proInitiated || showRestoreResult || requestedProduct == PRO_PRODUCT_ID,
            )
            return
        }
        billingStatus = "checking"
        if (proInitiated && requestedProduct != PRO_PRODUCT_ID && checkoutProduct != PRO_PRODUCT_ID) {
            proChecking = true
        }
        dispatchPro()
        dispatchSupport()
        val restoreRequested = showRestoreResult || restoreWhenReady
        val generation = ++ownershipQueryGeneration
        val returned = returnedCheckout()
        try {
            billingClient.queryPurchases { result, purchases ->
                mainHandler.post {
                    if (destroyed || generation != ownershipQueryGeneration) return@post
                    proChecking = false
                    if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                        if (restoreRequested) restoreWhenReady = false
                        billingStatus = "ready"
                        processPurchases(purchases, authoritative = true, restoreResult = restoreRequested, returned = returned)
                    } else {
                        billingStatus = if (result.responseCode == BillingClient.BillingResponseCode.SERVICE_DISCONNECTED) {
                            "disconnected"
                        } else {
                            "unavailable"
                        }
                        val product = requestedProduct
                        val hadProAction = product == PRO_PRODUCT_ID || restoreRequested || proInitiated
                        val hadSupportAction = product in SUPPORT_PRODUCT_IDS
                        requestedProduct = null
                        if (restoreRequested) restoreWhenReady = false
                        if (returned != null && returned == returnedCheckout()) {
                            checkoutProduct = null
                            checkoutSawPause = false
                        }
                        if (hadProAction && !entitled() && !purchasePending) {
                            proUnavailable = true
                        }
                        if (restoreRequested || product == PRO_PRODUCT_ID) {
                            dispatchPro(friendlyBillingError(result, PRO_PRODUCT_ID))
                        } else {
                            dispatchPro()
                        }
                        if (hadSupportAction) {
                            dispatchSupport(friendlyBillingError(result, product))
                        } else {
                            dispatchSupport()
                        }
                        scheduleAcknowledgementRetry()
                        scheduleSupportRetry()
                    }
                }
            }
        } catch (error: Throwable) {
            if (destroyed || generation != ownershipQueryGeneration) return
            proChecking = false
            Log.w("RapierBilling", "purchase ownership query could not start (${error.javaClass.simpleName})")
            billingStatus = "unavailable"
            val product = requestedProduct
            val hadProAction = product == PRO_PRODUCT_ID || restoreRequested || proInitiated
            val hadSupportAction = product in SUPPORT_PRODUCT_IDS
            requestedProduct = null
            if (restoreRequested) restoreWhenReady = false
            if (hadProAction && !entitled() && !purchasePending) {
                proUnavailable = true
            }
            dispatchPro(
                if (restoreRequested || product == PRO_PRODUCT_ID) {
                    "Google Play is temporarily unavailable. Try again shortly."
                } else proMessage,
            )
            dispatchSupport(
                if (hadSupportAction) {
                    "Google Play is temporarily unavailable. Try again shortly."
                } else "",
            )
            scheduleAcknowledgementRetry()
            scheduleSupportRetry()
        }
    }

    private fun processPurchases(
        purchases: List<Purchase>,
        authoritative: Boolean,
        restoreResult: Boolean,
        returned: ReturnedCheckout? = null,
    ) {
        billingStatus = "ready"
        if (authoritative && returned != null && returned == returnedCheckout()) {
            checkoutProduct = null
            checkoutSawPause = false
        }
        processSupportPurchases(purchases, authoritative)
        processProPurchases(purchases, authoritative, restoreResult)
        if (authoritative) requestedProduct?.let(::queryProductAndLaunch)
    }

    private fun processProPurchases(
        purchases: List<Purchase>,
        authoritative: Boolean,
        restoreResult: Boolean,
    ) {
        val relevant = purchases.filter {
            it.products.singleOrNull() == PRO_PRODUCT_ID && it.purchaseToken.isNotBlank()
        }
        if (relevant.isEmpty() && !authoritative && !restoreResult) {
            dispatchPro()
            return
        }
        val purchased = relevant.firstOrNull {
            it.purchaseState == Purchase.PurchaseState.PURCHASED
        }
        val pendingItem = relevant.firstOrNull {
            it.purchaseState == Purchase.PurchaseState.PENDING
        }
        val pendingPurchase = pendingItem != null

        if (purchased != null) {
            val wasUnlocked = prefs.safeBoolean(RapierState.PRO_ENTITLED)
            if (requestedProduct == PRO_PRODUCT_ID) requestedProduct = null
            if (checkoutProduct == PRO_PRODUCT_ID) {
                checkoutProduct = null
                checkoutSawPause = false
            }
            restoreWhenReady = false
            if (!setProUnlocked(true)) {
                proUnavailable = !entitled()
                dispatchPro(
                    "Purchase received, but Android couldn't retain ${BuildConfig.PRO_PRODUCT_NAME}. Free device storage, then tap Restore.",
                )
                return
            }
            setProPending(false, "")
            proOwnership = RapierProducts.PRO_OWNERSHIP_OWNED
            proUnavailable = false
            val needsAck = !isPurchaseAlreadyAcknowledged(purchased)
            val note = when {
                restoreResult -> "${BuildConfig.PRO_PRODUCT_NAME} restored."
                !wasUnlocked -> "${BuildConfig.PRO_PRODUCT_NAME} is unlocked."
                else -> ""
            }
            if (needsAck) {
                acknowledgeIfNeeded(purchased, unlockedNote = note)
            } else {
                clearPendingAcknowledgement(purchased.purchaseToken, markCompleted = true)
                dispatchPro(note)
            }
            return
        }

        if (pendingPurchase) {
            val wasPending = purchasePending
            if (requestedProduct == PRO_PRODUCT_ID) requestedProduct = null
            if (checkoutProduct == PRO_PRODUCT_ID) {
                checkoutProduct = null
                checkoutSawPause = false
            }
            restoreWhenReady = false
            if (authoritative) {
                setProUnlocked(false)
            }
            clearPendingAcknowledgement("", markCompleted = false)
            setProPending(true, pendingItem!!.purchaseToken)
            proOwnership = if (entitled()) RapierProducts.PRO_OWNERSHIP_OWNED else RapierProducts.PRO_OWNERSHIP_UNKNOWN
            proUnavailable = false
            dispatchPro(
                if (!wasPending || restoreResult) {
                    "Purchase pending. ${BuildConfig.PRO_PRODUCT_NAME} will unlock after Google Play confirms payment."
                } else proMessage
            )
            return
        }

        if (authoritative) {
            setProPending(false, "")
            clearPendingAcknowledgement("", markCompleted = false)
            setProUnlocked(false)
            proOwnership = if (entitled()) RapierProducts.PRO_OWNERSHIP_OWNED else RapierProducts.PRO_OWNERSHIP_ABSENT
            proUnavailable = false
        }
        when {
            restoreResult -> dispatchPro("No ${BuildConfig.PRO_PRODUCT_NAME} purchase was found for this Google Play account.")
            else -> dispatchPro("")
        }
    }

    private fun releasesCheckout(purchase: Purchase, checkout: String): Boolean {
        if (checkout !in SUPPORT_PRODUCT_IDS) return purchase.products.contains(checkout)
        return purchase.products.singleOrNull() == checkout && purchase.purchaseToken.isNotBlank() &&
            purchase.purchaseToken !in consumedSupportTokens &&
            (purchase.purchaseState == Purchase.PurchaseState.PENDING || purchase.purchaseState == Purchase.PurchaseState.PURCHASED)
    }

    private fun processSupportPurchases(purchases: List<Purchase>, authoritative: Boolean) {
        val wasPending = pendingSupportProducts.isNotEmpty()
        val support = purchases.mapNotNull { purchase ->
            val product = purchase.products.singleOrNull() ?: return@mapNotNull null
            if (product !in SUPPORT_PRODUCT_IDS || purchase.purchaseToken.isBlank()) null
            else purchase to product
        }
        if (authoritative) {
            pendingSupportProducts.clear()
            val ownedTokens = support.map { it.first.purchaseToken }.toSet()
            supportPurchases.keys.removeAll { it !in ownedTokens && it !in supportConsumptionAttempts }
        }
        for ((purchase, product) in support) {
            when (purchase.purchaseState) {
                Purchase.PurchaseState.PENDING -> pendingSupportProducts.add(product)
                Purchase.PurchaseState.PURCHASED -> {
                    pendingSupportProducts.remove(product)
                    if (purchase.purchaseToken !in consumedSupportTokens) {
                        supportPurchases[purchase.purchaseToken] = product
                    }
                }
            }
        }
        val requested = requestedProduct
        val alreadyOwned = requested in pendingSupportProducts || requested in supportPurchases.values
        if (alreadyOwned) requestedProduct = null
        dispatchSupport(if (pendingSupportProducts.isNotEmpty() && (!wasPending || alreadyOwned)) {
            "Support pending. Google Play will confirm payment."
        } else "")
        for ((token, product) in supportPurchases.toMap()) consumeSupport(token, product)
    }

    private fun consumeSupport(token: String, product: String) {
        if (token in consumedSupportTokens || token in supportConsumptionAttempts) return
        if (!billingClient.isReady) {
            scheduleSupportRetry()
            return
        }
        val generation = ++supportConsumptionGeneration
        supportConsumptionAttempts[token] = generation
        try {
            billingClient.consumePurchase(token) { result, consumedToken ->
                mainHandler.post {
                    if (destroyed || supportConsumptionAttempts[token] != generation) return@post
                    supportConsumptionAttempts.remove(token)
                    if (result.responseCode == BillingClient.BillingResponseCode.OK && consumedToken == token) {
                        supportPurchases.remove(token)
                        consumedSupportTokens.add(token)
                        supportRetryCount = 0
                        supportProduct = product
                        dispatchSupport("Thank you for supporting Rapier.")
                    } else {
                        Log.w("RapierBilling", "support consumption failed: code=${result.responseCode}")
                        billingStatus = "unavailable"
                        dispatchSupport("Google Play confirmation will retry.")
                        scheduleSupportRetry()
                    }
                }
            }
        } catch (error: Throwable) {
            supportConsumptionAttempts.remove(token)
            billingStatus = "unavailable"
            Log.w("RapierBilling", "support consumption could not start (${error.javaClass.simpleName})")
            dispatchSupport("Google Play confirmation will retry.")
            scheduleSupportRetry()
        }
    }

    private fun scheduleSupportRetry() {
        if (destroyed || supportPurchases.isEmpty() || supportRetryScheduled || supportRetryCount >= 3) return
        val delay = 2_000L * (1 shl supportRetryCount++)
        supportRetryScheduled = true
        mainHandler.postDelayed({
            supportRetryScheduled = false
            if (destroyed || supportPurchases.isEmpty()) return@postDelayed
            if (billingClient.isReady) queryOwnedPurchases(showRestoreResult = false, proInitiated = false)
            else connectBilling(force = true, proInitiated = false)
        }, delay)
    }

    private fun isPurchaseAlreadyAcknowledged(purchase: Purchase): Boolean {
        val token = purchase.purchaseToken
        if (token.isBlank()) return true
        return purchase.isAcknowledged ||
            token in completedAcknowledgements ||
            prefs.safeString(RapierState.PRO_ACKNOWLEDGED_TOKEN) == token
    }

    private fun clearPendingAcknowledgement(token: String, markCompleted: Boolean) {
        if (activeAcknowledgementToken.isNotBlank()) {
            activeAcknowledgements.remove(activeAcknowledgementToken)
            activeAcknowledgementToken = ""
        }
        acknowledgementPending = false
        acknowledgementPendingToken = ""
        acknowledgementRetryCount = 0
        val edit = prefs.edit().remove(RapierState.PRO_ACK_PENDING_TOKEN)
        if (markCompleted && token.isNotBlank()) {
            completedAcknowledgements.add(token)
            edit.putString(RapierState.PRO_ACKNOWLEDGED_TOKEN, token)
        }
        edit.commit()
    }

    private fun retainPendingAcknowledgement(token: String) {
        if (token.isBlank()) return
        acknowledgementPendingToken = token
        acknowledgementPending = true
        prefs.edit().putString(RapierState.PRO_ACK_PENDING_TOKEN, token).commit()
    }

    private fun scheduleAcknowledgementRetry() {
        if (destroyed || !acknowledgementPending || acknowledgementPendingToken.isBlank() ||
            acknowledgementRetryScheduled || acknowledgementRetryCount >= 4
        ) return
        val delay = 2_000L * (1 shl acknowledgementRetryCount++)
        acknowledgementRetryScheduled = true
        mainHandler.postDelayed({
            acknowledgementRetryScheduled = false
            if (destroyed || !acknowledgementPending || acknowledgementPendingToken.isBlank()) return@postDelayed
            if (billingClient.isReady) queryOwnedPurchases(showRestoreResult = false, proInitiated = false)
            else connectBilling(force = true, proInitiated = false)
        }, delay)
    }

    private fun acknowledgeIfNeeded(purchase: Purchase, unlockedNote: String = "") {
        val token = purchase.purchaseToken
        if (token.isBlank() || isPurchaseAlreadyAcknowledged(purchase)) {
            clearPendingAcknowledgement(token, markCompleted = token.isNotBlank())
            dispatchPro(unlockedNote)
            return
        }
        retainPendingAcknowledgement(token)
        if (activeAcknowledgementToken == token || token in activeAcknowledgements) {
            dispatchPro(unlockedNote)
            return
        }
        if (!billingClient.isReady) {
            dispatchPro(unlockedNote)
            scheduleAcknowledgementRetry()
            return
        }
        val attemptGeneration = ++acknowledgementGeneration
        activeAcknowledgementToken = token
        activeAcknowledgements.add(token)
        dispatchPro(unlockedNote)
        try {
            billingClient.acknowledgePurchase(token) { result ->
                mainHandler.post {
                    if (destroyed || attemptGeneration != acknowledgementGeneration || activeAcknowledgementToken != token) {
                        return@post
                    }
                    activeAcknowledgements.remove(token)
                    activeAcknowledgementToken = ""
                    if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                        clearPendingAcknowledgement(token, markCompleted = true)
                        dispatchPro("")
                    } else {
                        Log.w("RapierBilling", "purchase acknowledgement failed: code=${result.responseCode}")
                        retainPendingAcknowledgement(token)
                        dispatchPro("${BuildConfig.PRO_PRODUCT_NAME} is unlocked. Google Play confirmation will retry the next time ${BuildConfig.APP_DISPLAY_NAME} checks your purchase.")
                        scheduleAcknowledgementRetry()
                    }
                }
            }
        } catch (error: Throwable) {
            if (attemptGeneration == acknowledgementGeneration && activeAcknowledgementToken == token) {
                activeAcknowledgements.remove(token)
                activeAcknowledgementToken = ""
            }
            retainPendingAcknowledgement(token)
            Log.w("RapierBilling", "purchase acknowledgement could not start (${error.javaClass.simpleName})")
            dispatchPro("${BuildConfig.PRO_PRODUCT_NAME} is unlocked. Google Play confirmation will retry the next time ${BuildConfig.APP_DISPLAY_NAME} checks your purchase.")
            scheduleAcknowledgementRetry()
        }
    }

    private fun setProPending(pending: Boolean, token: String): Boolean {
        purchasePending = pending
        val edit = prefs.edit().putBoolean(RapierState.PRO_PENDING, pending)
        if (pending && token.isNotBlank()) edit.putString(RapierState.PRO_PENDING_TOKEN, token)
        else edit.remove(RapierState.PRO_PENDING_TOKEN)
        return edit.commit()
    }

    private fun setProUnlocked(unlocked: Boolean): Boolean {
        if (prefs.safeBoolean(RapierState.PRO_ENTITLED) == unlocked) return true
        val committed = prefs.edit().putBoolean(RapierState.PRO_ENTITLED, unlocked).commit()
        if (!committed) {
            Log.w("RapierBilling", "could not persist ${BuildConfig.PRO_PRODUCT_NAME} state")
        } else if (BuildConfig.NATIVE_APP == "rapier") NotesWidgetState.entitlementChanged(activity.applicationContext)
        return committed
    }

    fun entitled(): Boolean = granted(activity)

    fun redeemReview(code: String): org.json.JSONObject {
        if (!RapierReviewAccess.matches(code)) {
            return dispatchPro("That review code was not recognized.")
        }
        if (prefs.safeBoolean(RapierState.REVIEW_ACCESS)) {
            proOwnership = RapierProducts.PRO_OWNERSHIP_OWNED
            proUnavailable = false
            return dispatchPro("Review access is already unlocked on this installation.")
        }
        if (!prefs.edit().putBoolean(RapierState.REVIEW_ACCESS, true).commit()) {
            Log.w("RapierBilling", "could not persist Play review access")
            if (!entitled() && !purchasePending) proUnavailable = true
            return dispatchPro("Android could not retain review access. Free device storage and try again.")
        }
        proOwnership = RapierProducts.PRO_OWNERSHIP_OWNED
        proUnavailable = false
        setProPending(false, "")
        if (BuildConfig.NATIVE_APP == "rapier") NotesWidgetState.entitlementChanged(activity.applicationContext)
        return dispatchPro("Review access unlocked. Every ${BuildConfig.PRO_PRODUCT_NAME} feature is available on this installation.")
    }

    private fun currentProStateAndOwnership(): Pair<String, String> {
        val unlocked = entitled()
        val ownership = if (unlocked) RapierProducts.PRO_OWNERSHIP_OWNED else proOwnership
        val phase = when {
            proCheckoutActive() && !unlocked -> RapierProducts.PRO_STATE_PURCHASING
            !unlocked && purchasePending && !restoreWhenReady -> RapierProducts.PRO_STATE_PENDING
            proChecking || restoreWhenReady -> RapierProducts.PRO_STATE_CHECKING
            unlocked -> RapierProducts.PRO_STATE_UNLOCKED
            purchasePending -> RapierProducts.PRO_STATE_PENDING
            proUnavailable -> RapierProducts.PRO_STATE_UNAVAILABLE
            else -> RapierProducts.PRO_STATE_LOCKED
        }
        return phase to ownership
    }

    private fun proStateJson(messageOverride: String? = null): org.json.JSONObject {
        if (messageOverride != null) proMessage = messageOverride
        val (phase, ownership) = currentProStateAndOwnership()
        if (phase != publishedState || ownership != publishedOwnership || proMessage != publishedMessage) {
            proRevision += 1
            publishedState = phase
            publishedOwnership = ownership
            publishedMessage = proMessage
        }
        return org.json.JSONObject().apply {
            put("app", BuildConfig.NATIVE_APP)
            put("product", PRO_PRODUCT_ID)
            put("revision", proRevision)
            put("state", publishedState)
            put("ownership", publishedOwnership)
            put("message", publishedMessage)
        }
    }

    private fun dispatchPro(messageOverride: String? = null): org.json.JSONObject =
        proStateJson(messageOverride).also {
            activity.restoreLauncherIcon()
            eventSink("pro.changed", it)
        }

    private fun supportStateJson(message: String = ""): org.json.JSONObject =
        org.json.JSONObject().apply {
            put("available", SUPPORT_PRODUCT_IDS.isNotEmpty())
            put("products", org.json.JSONArray(SUPPORT_PRODUCT_IDS))
            put("billingStatus", if (checkoutProduct != null) "launching" else billingStatus)
            put("purchasePending", pendingSupportProducts.isNotEmpty())
            put("consumptionPending", supportPurchases.isNotEmpty())
            if (supportProduct.isNotBlank()) put("product", supportProduct)
            if (message.isNotBlank()) put("message", message)
        }

    private fun dispatchSupport(message: String = ""): org.json.JSONObject =
        supportStateJson(message).also { eventSink("support.changed", it) }

    private fun dispatchPurchase(product: String?, message: String) {
        if (product in SUPPORT_PRODUCT_IDS) {
            dispatchPro()
            dispatchSupport(message)
        } else {
            dispatchPro(message)
            dispatchSupport("")
        }
    }

    private fun productName(product: String?): String =
        if (product in SUPPORT_PRODUCT_IDS) RapierProducts.SUPPORT_NAME else BuildConfig.PRO_PRODUCT_NAME

    private fun friendlyBillingError(result: BillingResult, product: String? = null): String {
        return when (result.responseCode) {
            BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE,
            BillingClient.BillingResponseCode.SERVICE_DISCONNECTED,
            BillingClient.BillingResponseCode.NETWORK_ERROR ->
                "Google Play is temporarily unavailable. Try again when you are online."
            BillingClient.BillingResponseCode.BILLING_UNAVAILABLE ->
                "Google Play billing is not available on this device or account."
            BillingClient.BillingResponseCode.ITEM_UNAVAILABLE ->
                "${productName(product)} is not available yet."
            BillingClient.BillingResponseCode.DEVELOPER_ERROR ->
                "${productName(product)} is not configured correctly in Google Play."
            else -> "Google Play could not complete the request."
        }
    }

    fun destroy() {
        destroyed = true
        billingConnectionGeneration += 1
        catalogQueryGeneration += 1
        ownershipQueryGeneration += 1
        acknowledgementGeneration += 1
        if (activeAcknowledgementToken.isNotBlank()) {
            activeAcknowledgements.remove(activeAcknowledgementToken)
            activeAcknowledgementToken = ""
        }
        supportConsumptionAttempts.clear()
        mainHandler.removeCallbacksAndMessages(null)
        if (billingClientDelegate.isInitialized()) {
            try { billingClient.endConnection() } catch (_: Throwable) {}
        }
    }

    companion object {
        fun granted(context: Context): Boolean {
            val prefs = context.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
            return ProGate.entitled(prefs.safeBoolean(RapierState.PRO_ENTITLED), prefs.safeBoolean(RapierState.REVIEW_ACCESS))
        }

        internal fun resetAcknowledgementsForTest() {
            activeAcknowledgements.clear()
            completedAcknowledgements.clear()
        }

        private val activeAcknowledgements = mutableSetOf<String>()
        private val completedAcknowledgements = mutableSetOf<String>()
        private const val PRO_PRODUCT_ID = BuildConfig.PRO_PRODUCT_ID
        private val SUPPORT_PRODUCT_IDS = if (BuildConfig.NATIVE_APP == "rapier") RapierProducts.SUPPORT_PRODUCT_IDS else emptySet()
        private const val BILLING_START_DELAY_MS = 1_200L
    }
}
