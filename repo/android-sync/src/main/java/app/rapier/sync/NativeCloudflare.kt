package app.rapier.sync

import java.io.File
import java.net.URI
import org.json.JSONObject

class NativeCloudflare(
    private val base: File,
    private val custody: String,
    private val slotProvider: ((String) -> CredentialSlot)? = null,
    private val http: CloudflareTokenPost = CloudflareOAuthHttp(),
    private val durability: FileDurability = androidFileDurability,
) {
    companion object {
        val registration: CloudflareRegistration? by lazy {
            if (BuildConfig.CLOUDFLARE_CLIENT_ID.isEmpty() || BuildConfig.CLOUDFLARE_REDIRECT.isEmpty() || BuildConfig.CLOUDFLARE_SCOPES.isEmpty()) null
            else try { CloudflareRegistration(BuildConfig.CLOUDFLARE_CLIENT_ID, URI(BuildConfig.CLOUDFLARE_REDIRECT), BuildConfig.CLOUDFLARE_SCOPES.split(' ').filter { it.isNotEmpty() }) }
            catch (_: Exception) { null }
        }
        private fun slotOf(base: File, slot: ((String) -> CredentialSlot)?, name: String, durability: FileDurability): CredentialSlot =
            slot?.invoke(name) ?: SecretBox(File(base, "providers"), durability).slot(name)

        private fun route(base: File, slot: ((String) -> CredentialSlot)? = null, durability: FileDurability = androidFileDurability) = slotOf(base, slot, "cloudflare-pending-route", durability)
        private fun readRoute(base: File, slot: ((String) -> CredentialSlot)? = null, durability: FileDurability = androidFileDurability): Pair<String, String>? =
            route(base, slot, durability).read()?.let { bytes ->
                try {
                    val obj = JSONObject(String(bytes, Charsets.UTF_8))
                    val id = obj.getString("custody").takeIf { SyncPolicy.opaqueId.matches(it) } ?: return@let null
                    val purpose = obj.optString("purpose", "plain").takeIf { it == "plain" || it == "r2" } ?: "plain"
                    id to purpose
                } catch (_: Exception) { null } finally { bytes.fill(0) }
            }
        internal fun routed(base: File, slot: ((String) -> CredentialSlot)? = null, durability: FileDurability = androidFileDurability): String? =
            readRoute(base, slot, durability)?.first
        internal fun routedPurpose(base: File, slot: ((String) -> CredentialSlot)? = null, durability: FileDurability = androidFileDurability): String? =
            readRoute(base, slot, durability)?.second
        fun r2Registration(registration: CloudflareRegistration): CloudflareRegistration =
            CloudflareRegistration(registration.clientId, registration.redirect, (registration.scopes + CloudflareSetup.R2_SCOPE).distinct())
        private fun folderSlot(base: File, custody: String, slot: ((String) -> CredentialSlot)? = null, durability: FileDurability = androidFileDurability) =
            slotOf(base, slot, "cloudflare-plain-folder-$custody", durability)
        private fun bindingSlot(base: File, custody: String, slot: ((String) -> CredentialSlot)? = null, durability: FileDurability = androidFileDurability) =
            slotOf(base, slot, "cloudflare-plain-binding-$custody", durability)
        private fun deviceKeySlot(base: File, custody: String, slot: ((String) -> CredentialSlot)? = null, durability: FileDurability = androidFileDurability) =
            slotOf(base, slot, "cloudflare-device-key-$custody", durability)

        private data class PlainBinding(val accountId: String, val endpoint: String, val folder: String, val workspaceId: String)
        private data class DeviceKeyRecord(val deviceId: String, val deviceName: String, val deviceKey: String)

        private fun readBinding(slot: CredentialSlot, custody: String): PlainBinding? = synchronized(slot.monitor) {
            val bytes = slot.read() ?: return@synchronized null
            try {
                val record = JSONObject(String(bytes, Charsets.UTF_8))
                if (record.opt("schema") != 2 || record.optString("custody") != custody) throw IllegalArgumentException()
                val account = record.getString("accountId"); val endpoint = record.getString("endpoint"); val folder = record.getString("folder")
                if (!SyncPolicy.opaqueId.matches(account) || AccessProtocol.origin(endpoint) != endpoint) throw IllegalArgumentException()
                plainFolder(folder)
                val workspaceId = record.getString("workspaceId")
                if (!CloudflareSetup.WORKSPACE_ID.matches(workspaceId)) throw IllegalArgumentException()
                PlainBinding(account, endpoint, folder, workspaceId)
            } catch (_: Exception) { throw Refusal("CREDENTIAL", "The saved Cloudflare binding could not be read. Forget it before setting it up again.") }
            finally { bytes.fill(0) }
        }

        private fun readDeviceKey(slot: CredentialSlot, custody: String): DeviceKeyRecord? = synchronized(slot.monitor) {
            val bytes = slot.read() ?: return@synchronized null
            try {
                val record = JSONObject(String(bytes, Charsets.UTF_8))
                if (record.opt("schema") != 1 || record.optString("custody") != custody) throw IllegalArgumentException()
                val id = record.getString("deviceId")
                val name = record.optString("deviceName", "Android phone").trim().ifEmpty { "Android phone" }
                val key = record.getString("deviceKey")
                if (!CloudflareSetup.WORKSPACE_ID.matches(id) || !CloudflareSetup.isDeviceKey(key)) throw IllegalArgumentException()
                DeviceKeyRecord(id, name, key)
            } catch (_: Exception) { throw Refusal("CREDENTIAL", "The saved Cloudflare device key could not be read. Sign in again.") }
            finally { bytes.fill(0) }
        }

        private fun mintAndDropOAuth(
            custody: String,
            binding: PlainBinding,
            owner: NativeCloudflare,
            destination: R2Destination,
            keyHolder: CredentialSlot,
            deviceName: String,
            exchange: () -> Exchange,
        ): DeviceKeyRecord {
            val mintEx = exchange()
            val minted = try {
                CloudflareSetup.mintDeviceKey(
                    binding.endpoint,
                    binding.workspaceId,
                    deviceName,
                    { owner.bearer(destination) },
                    mintEx,
                    { rejected -> owner.credentials.bearer(destination, rejected) },
                )
            } finally { mintEx.abort() }
            val expected = DeviceKeyRecord(minted.device.id, minted.device.name, minted.deviceKey)
            synchronized(keyHolder.monitor) {
                val encoded = JSONObject()
                    .put("schema", 1)
                    .put("custody", custody)
                    .put("deviceId", expected.deviceId)
                    .put("deviceName", expected.deviceName)
                    .put("deviceKey", expected.deviceKey)
                    .toString().toByteArray(Charsets.UTF_8)
                try { keyHolder.write(encoded) } finally { encoded.fill(0) }
                if (readDeviceKey(keyHolder, custody) != expected)
                    throw Refusal("STORAGE", "The Cloudflare device key was not committed.")
            }
            try { owner.credentials.forget() } catch (_: Exception) {   }
            return expected
        }

        fun completePending(base: File, callback: URI, durability: FileDurability = androidFileDurability): String {
            val custody = routed(base, durability = durability) ?: throw Refusal("OAUTH_STATE", "No Cloudflare sign-in is waiting on this device.")
            val id = NativeCloudflare(base, custody, durability = durability).complete(callback)
            route(base, durability = durability).remove()
            return id
        }

        fun beginPlain(
            base: File,
            folder: String,
            registration: CloudflareRegistration,
            consent: Boolean,
            slot: ((String) -> CredentialSlot)? = null,
            http: CloudflareTokenPost = CloudflareOAuthHttp(),
            custody: String = Durable.random(),
            durability: FileDurability = androidFileDurability,
        ): Pair<String, URI> {
            plainFolder(folder)
            folderSlot(base, custody, slot, durability).write(folder.toByteArray(Charsets.UTF_8))
            return try {
                custody to NativeCloudflare(base, custody, slot, http, durability)
                    .begin(registration, "0".repeat(32), CloudflareSetup.BUCKET, "default", consent)
            } catch (error: Exception) {
                folderSlot(base, custody, slot, durability).remove()
                throw error
            }
        }

        fun completePlain(
            base: File,
            callback: URI,
            notPrivateAcknowledged: Boolean,
            requestedAccountId: String? = null,
            slot: ((String) -> CredentialSlot)? = null,
            http: CloudflareTokenPost = CloudflareOAuthHttp(),
            exchange: () -> Exchange = { SocketExchange() },
            apiOrigin: String = SyncPolicy.API_ORIGIN,
            durability: FileDurability = androidFileDurability,
            deviceName: String = "Android phone",
        ): String {
            val custody = routed(base, slot, durability) ?: throw Refusal("OAUTH_STATE", "No Cloudflare sign-in is waiting on this device.")
            val owner = NativeCloudflare(base, custody, slot, http, durability)
            owner.credentials.complete(callback)
            val id = approvePlain(base, custody, notPrivateAcknowledged, requestedAccountId, slot, http, exchange, apiOrigin, durability, deviceName)
            route(base, slot, durability).remove()
            return id
        }

        fun approvePlain(
            base: File,
            custody: String,
            notPrivateAcknowledged: Boolean,
            requestedAccountId: String? = null,
            slot: ((String) -> CredentialSlot)? = null,
            http: CloudflareTokenPost = CloudflareOAuthHttp(),
            exchange: () -> Exchange = { SocketExchange() },
            apiOrigin: String = SyncPolicy.API_ORIGIN,
            durability: FileDurability = androidFileDurability,
            deviceName: String = "Android phone",
        ): String {
            val folder = sealedFolder(base, custody, slot, durability) ?: throw Refusal("OAUTH_STATE", "Start the Cloudflare sign-in again.")
            val owner = NativeCloudflare(base, custody, slot, http, durability)
            val holder = bindingSlot(base, custody, slot, durability)
            val keyHolder = deviceKeySlot(base, custody, slot, durability)
            val existingKey = readDeviceKey(keyHolder, custody)
            val destination = if (existingKey == null) owner.credentials.approvedDestination() else null
            val binding = synchronized(holder.monitor) {
                val existing = readBinding(holder, custody)
                if (existing != null) {
                    if (existing.folder != folder || !requestedAccountId.isNullOrBlank() && requestedAccountId.lowercase() != existing.accountId)
                        throw Refusal("AUTHORITY", "Forget this Cloudflare destination before choosing another account or folder.")
                    if (destination != null) {
                        val upEx = exchange()
                        val ensured = try {
                            CloudflareSetup.ensureWorker({ owner.bearer(destination) }, upEx, create = true, requestedAccountId = existing.accountId, apiOrigin = apiOrigin)
                        } finally { upEx.abort() }
                        if (ensured.endpoint != existing.endpoint)
                            throw Refusal("AUTHORITY", "The Cloudflare sync Worker address does not match this folder.")
                        val healthEx = exchange()
                        val verifiedWs = try {
                            CloudflareSetup.workspaceIdentity(existing.endpoint, { owner.bearer(destination) }, healthEx,
                                { rejected -> owner.credentials.bearer(destination, rejected) })
                        } finally { healthEx.abort() }
                        if (verifiedWs != existing.workspaceId)
                            throw Refusal("AUTHORITY", "The Cloudflare sync workspace changed.")
                    }
                    existing
                } else {
                    if (PlainDestinations(File(base, "plain"), durability).approved().any { it.service == CloudflareSetup.SERVICE && it.account == custody })
                        throw Refusal("CREDENTIAL", "Forget this Cloudflare destination before setting up its missing binding again.")
                    val dest = destination ?: throw Refusal("OAUTH_STATE", "Start the Cloudflare sign-in again.")
                    val setupExchange = exchange()
                    val setup = try {
                        CloudflareSetup.ensureWorker({ owner.bearer(dest) }, setupExchange, create = true, requestedAccountId = requestedAccountId, apiOrigin = apiOrigin)
                    } finally { setupExchange.abort() }
                    val healthExchange = exchange()
                    val workspaceId = try {
                        CloudflareSetup.workspaceIdentity(setup.endpoint, { owner.bearer(dest) }, healthExchange,
                            { rejected -> owner.credentials.bearer(dest, rejected) })
                    } finally { healthExchange.abort() }
                    val found = PlainBinding(setup.accountId, setup.endpoint, folder, workspaceId)
                    val record = JSONObject().put("schema", 2).put("custody", custody).put("accountId", found.accountId)
                        .put("endpoint", found.endpoint).put("folder", found.folder).put("workspaceId", found.workspaceId).toString().toByteArray(Charsets.UTF_8)
                    try { holder.write(record) } finally { record.fill(0) }
                    if (readBinding(holder, custody) != found) throw Refusal("STORAGE", "The Cloudflare destination binding was not committed.")
                    found
                }
            }
            val storeExchange = exchange()
            val store = if (existingKey != null) {
                CloudflarePlainStore(binding.endpoint, folder, binding.workspaceId, { existingKey.deviceKey }, storeExchange,
                    { _ -> throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.") })
            } else {
                val dest = destination!!
                CloudflarePlainStore(binding.endpoint, folder, binding.workspaceId, { owner.bearer(dest) }, storeExchange,
                    { rejected -> owner.credentials.bearer(dest, rejected) })
            }
            val approvedId = try {
                PlainPlaces.approve(PlainDestinations(File(base, "plain"), durability), CloudflareSetup.SERVICE, custody, folder, notPrivateAcknowledged, store)
            } finally { store.close() }
            if (existingKey == null && destination != null) {
                mintAndDropOAuth(custody, binding, owner, destination, keyHolder, deviceName, exchange)
            }
            return approvedId
        }

        fun sealedFolder(base: File, custody: String, slot: ((String) -> CredentialSlot)? = null, durability: FileDurability = androidFileDurability): String? {
            val bytes = folderSlot(base, custody, slot, durability).read() ?: return null
            return try { String(bytes, Charsets.UTF_8).also { plainFolder(it) } } catch (_: Exception) { null } finally { bytes.fill(0) }
        }

        fun connectedPlain(base: File, custody: String, slot: ((String) -> CredentialSlot)? = null, durability: FileDurability = androidFileDurability): Boolean {
            if (!SyncPolicy.opaqueId.matches(custody)) return false
            readBinding(bindingSlot(base, custody, slot, durability), custody) ?: return false
            return try { readDeviceKey(deviceKeySlot(base, custody, slot, durability), custody) } catch (_: Exception) { null } != null
        }

        internal fun unfinishedPlain(base: File, approved: Collection<String>, slot: ((String) -> CredentialSlot)? = null, durability: FileDurability = androidFileDurability): List<Unfinished> {
            val approvedSet = approved.toSet()
            return (listOfNotNull(routed(base, slot, durability)) + approved).distinct().mapNotNull { id ->
                val hasKey = id in approvedSet && try { readDeviceKey(deviceKeySlot(base, id, slot, durability), id) != null } catch (_: Exception) { false }
                if (hasKey) return@mapNotNull null
                val owner = try { NativeCloudflare(base, id, slot, durability = durability) } catch (_: Exception) { return@mapNotNull null }
                val state = owner.status()
                PlainRecovery.cloudflareKind(state.phase, owner.credentials.isRevoking(), id in approvedSet)?.let {
                    Unfinished(CloudflareSetup.SERVICE, id, it, sealedFolder(base, id, slot, durability))
                }
            }
        }

        fun beginR2(
            base: File,
            custody: String,
            registration: CloudflareRegistration,
            consent: Boolean,
            slot: ((String) -> CredentialSlot)? = null,
            http: CloudflareTokenPost = CloudflareOAuthHttp(),
            durability: FileDurability = androidFileDurability,
        ): URI {
            if (!SyncPolicy.opaqueId.matches(custody)) throw Refusal("AUTHORITY", "A public identifier is required.")
            val binding = readBinding(bindingSlot(base, custody, slot, durability), custody)
                ?: throw Refusal("AUTH", "Sign in to Cloudflare first.")
            val waiting = routed(base, slot, durability)
            if (waiting != null && waiting != custody && NativeCloudflare(base, waiting, slot, http, durability).status().phase == CloudflarePhase.WAITING) {
                throw Refusal("OAUTH_CUSTODY", "Finish or forget it first.")
            }
            val owner = NativeCloudflare(base, custody, slot, http, durability)
            if (owner.status().phase != CloudflarePhase.EMPTY) {
                owner.credentials.forget()
            }
            val routeSlot = route(base, slot, durability)
            routeSlot.write(JSONObject().put("schema", 1).put("custody", custody).put("purpose", "r2").toString().toByteArray(Charsets.UTF_8))
            return try {
                owner.credentials.begin(
                    r2Registration(registration),
                    R2Destination("0".repeat(32), binding.accountId, CloudflareSetup.r2BucketName(binding.accountId), custody, "default"),
                    consent,
                )
            } catch (error: Exception) {
                if (routed(base, slot, durability) == custody) routeSlot.remove()
                throw error
            }
        }

        fun cancelR2(
            base: File,
            custody: String,
            slot: ((String) -> CredentialSlot)? = null,
            http: CloudflareTokenPost = CloudflareOAuthHttp(),
            durability: FileDurability = androidFileDurability,
        ) {
            if (!SyncPolicy.opaqueId.matches(custody)) return
            try { NativeCloudflare(base, custody, slot, http, durability).credentials.forget() } catch (_: Exception) {}
            val current = readRoute(base, slot, durability)
            if (current != null && current.first == custody && current.second == "r2") {
                route(base, slot, durability).remove()
            }
        }

        fun completeR2(
            base: File,
            callback: URI,
            slot: ((String) -> CredentialSlot)? = null,
            http: CloudflareTokenPost = CloudflareOAuthHttp(),
            exchange: () -> Exchange = { SocketExchange() },
            apiOrigin: String = SyncPolicy.API_ORIGIN,
            durability: FileDurability = androidFileDurability,
            deviceName: String = "Android phone",
        ): CloudflareSetup.StorageStatus {
            val routedInfo = readRoute(base, slot, durability)
            if (routedInfo == null || routedInfo.second != "r2") {
                throw Refusal("OAUTH_STATE", "No Cloudflare R2 sign-in is waiting on this device.")
            }
            val custody = routedInfo.first
            val binding = readBinding(bindingSlot(base, custody, slot, durability), custody)
                ?: throw Refusal("AUTH", "Sign in to Cloudflare first.")
            val owner = NativeCloudflare(base, custody, slot, http, durability)
            try {
                owner.credentials.complete(callback)
                val dest = owner.credentials.approvedDestination()
                val enableEx = exchange()
                val enabled = try {
                    CloudflareSetup.enableR2({ owner.bearer(dest) }, enableEx, requestedAccountId = binding.accountId, apiOrigin = apiOrigin)
                } finally { enableEx.abort() }
                if (enabled.endpoint != binding.endpoint) {
                    throw Refusal("AUTHORITY", "The Cloudflare sync Worker address does not match this folder.")
                }
                val healthEx = exchange()
                val verifiedWs = try {
                    CloudflareSetup.workspaceIdentity(binding.endpoint, { owner.bearer(dest) }, healthEx,
                        { rejected -> owner.credentials.bearer(dest, rejected) })
                } finally { healthEx.abort() }
                if (verifiedWs != binding.workspaceId) {
                    throw Refusal("AUTHORITY", "The Cloudflare sync workspace changed.")
                }
                val keyHolder = deviceKeySlot(base, custody, slot, durability)
                mintAndDropOAuth(custody, binding, owner, dest, keyHolder, deviceName, exchange)
                route(base, slot, durability).remove()
            } catch (error: Exception) {
                try { owner.credentials.forget() } catch (_: Exception) {}
                val current = readRoute(base, slot, durability)
                if (current != null && current.first == custody && current.second == "r2") {
                    route(base, slot, durability).remove()
                }
                throw error
            }
            return storageStatus(base, custody, slot, exchange, durability)
        }

        fun storageStatus(
            base: File,
            custody: String,
            slot: ((String) -> CredentialSlot)? = null,
            exchange: () -> Exchange = { SocketExchange() },
            durability: FileDurability = androidFileDurability,
        ): CloudflareSetup.StorageStatus {
            if (!SyncPolicy.opaqueId.matches(custody)) throw Refusal("AUTHORITY", "A public identifier is required.")
            val binding = readBinding(bindingSlot(base, custody, slot, durability), custody)
                ?: throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
            val keyHolder = deviceKeySlot(base, custody, slot, durability)
            val heldKey = readDeviceKey(keyHolder, custody)
                ?: throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
            val ex = exchange()
            return try {
                CloudflareSetup.storageStatus(binding.endpoint, binding.workspaceId, { heldKey.deviceKey }, ex)
            } catch (e: Refusal) {
                if (e.code == "AUTH") keyHolder.remove()
                throw e
            } finally { ex.abort() }
        }

        fun configureStorage(
            base: File,
            custody: String,
            guardOn: Boolean,
            slot: ((String) -> CredentialSlot)? = null,
            exchange: () -> Exchange = { SocketExchange() },
            durability: FileDurability = androidFileDurability,
        ): CloudflareSetup.StorageStatus {
            if (!SyncPolicy.opaqueId.matches(custody)) throw Refusal("AUTHORITY", "A public identifier is required.")
            val binding = readBinding(bindingSlot(base, custody, slot, durability), custody)
                ?: throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
            val keyHolder = deviceKeySlot(base, custody, slot, durability)
            val heldKey = readDeviceKey(keyHolder, custody)
                ?: throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
            val ex = exchange()
            return try {
                CloudflareSetup.configureStorage(binding.endpoint, binding.workspaceId, guardOn, { heldKey.deviceKey }, ex)
            } catch (e: Refusal) {
                if (e.code == "AUTH") keyHolder.remove()
                throw e
            } finally { ex.abort() }
        }

        fun listDevices(
            base: File,
            custody: String,
            slot: ((String) -> CredentialSlot)? = null,
            exchange: () -> Exchange = { SocketExchange() },
            durability: FileDurability = androidFileDurability,
        ): List<CloudflareSetup.DeviceRow> {
            if (!SyncPolicy.opaqueId.matches(custody)) throw Refusal("AUTHORITY", "A public identifier is required.")
            val binding = readBinding(bindingSlot(base, custody, slot, durability), custody)
                ?: throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
            val keyHolder = deviceKeySlot(base, custody, slot, durability)
            val heldKey = readDeviceKey(keyHolder, custody)
                ?: throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
            val ex = exchange()
            return try {
                CloudflareSetup.listDevices(binding.endpoint, binding.workspaceId, { heldKey.deviceKey }, ex)
            } catch (e: Refusal) {
                if (e.code == "AUTH") keyHolder.remove()
                throw e
            } finally { ex.abort() }
        }

        fun removeDevice(
            base: File,
            custody: String,
            deviceId: String,
            slot: ((String) -> CredentialSlot)? = null,
            exchange: () -> Exchange = { SocketExchange() },
            durability: FileDurability = androidFileDurability,
        ): Boolean {
            if (!SyncPolicy.opaqueId.matches(custody)) throw Refusal("AUTHORITY", "A public identifier is required.")
            val binding = readBinding(bindingSlot(base, custody, slot, durability), custody)
                ?: throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
            val keyHolder = deviceKeySlot(base, custody, slot, durability)
            val heldKey = readDeviceKey(keyHolder, custody)
                ?: throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
            val removingSelf = heldKey.deviceId == deviceId
            val ex = exchange()
            val removed = try {
                CloudflareSetup.removeDevice(binding.endpoint, binding.workspaceId, deviceId, { heldKey.deviceKey }, ex)
            } catch (e: Refusal) {
                if (e.code == "AUTH") keyHolder.remove()
                throw e
            } finally { ex.abort() }
            if (removingSelf) keyHolder.remove()
            return removed
        }

        fun forgetPlain(
            base: File,
            custody: String,
            slot: ((String) -> CredentialSlot)? = null,
            http: CloudflareTokenPost = CloudflareOAuthHttp(),
            durability: FileDurability = androidFileDurability,
            exchange: () -> Exchange = { SocketExchange() },
        ): CredentialForget {
            val binding = try { readBinding(bindingSlot(base, custody, slot, durability), custody) } catch (_: Exception) { null }
            val keyHolder = deviceKeySlot(base, custody, slot, durability)
            val heldKey = try { readDeviceKey(keyHolder, custody) } catch (_: Exception) { null }
            if (binding != null && heldKey != null) {
                val ex = exchange()
                try { CloudflareSetup.removeDevice(binding.endpoint, binding.workspaceId, heldKey.deviceId, { heldKey.deviceKey }, ex) }
                catch (_: Exception) {   }
                finally { ex.abort() }
            }
            keyHolder.remove()
            val outcome = NativeCloudflare(base, custody, slot, http, durability).forget()
            if (outcome.localRemoved) {
                folderSlot(base, custody, slot, durability).remove()
                bindingSlot(base, custody, slot, durability).remove()
                val prefix = "cloudflare-plain-cache-" + custody + "-"
                val cached = base.listFiles() ?: throw Refusal("STORAGE", "The retained Cloudflare listings could not be removed.")
                for (file in cached.filter { it.name.startsWith(prefix) && SyncPolicy.opaqueId.matches(it.name.removePrefix(prefix)) }) {
                    if (!file.delete()) throw Refusal("STORAGE", "The retained Cloudflare listing could not be removed.")
                }
                durability.syncDirectory(base)
            }
            return outcome
        }

        internal fun openPlain(
            base: File,
            place: PlainDestination,
            slot: ((String) -> CredentialSlot)? = null,
            exchange: () -> Exchange = { SocketExchange() },
            durability: FileDurability = androidFileDurability,
        ): PlainStore {
            if (place.service != CloudflareSetup.SERVICE || !SyncPolicy.opaqueId.matches(place.account)) {
                throw Refusal("AUTHORITY", "This is not an approved Cloudflare sync folder.")
            }
            val binding = readBinding(bindingSlot(base, place.account, slot, durability), place.account)
                ?: throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
            if (binding.folder != place.folder) throw Refusal("AUTHORITY", "The saved Cloudflare folder changed.")
            if (!SyncPolicy.opaqueId.matches(place.id) || !SyncPolicy.opaqueId.matches(place.marker))
                throw Refusal("AUTHORITY", "This Cloudflare folder has no complete approved identity.")
            val cache = CloudflarePlainStore.Cache(File(base, "cloudflare-plain-cache-" + place.account + "-" + place.id),
                place.id, place.marker, durability)
            val keyHolder = deviceKeySlot(base, place.account, slot, durability)
            val heldKey = readDeviceKey(keyHolder, place.account)
                ?: throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
            return CloudflarePlainStore(
                binding.endpoint,
                place.folder,
                binding.workspaceId,
                { heldKey.deviceKey },
                exchange(),
                { _ ->
                    keyHolder.remove()
                    throw Refusal("AUTH", "sign in again to keep syncing. your notes are safe here.")
                },
                cache,
            )
        }
    }

    internal val credentials: CloudflareAccount
    private val destinations: DestinationStore
    init {
        if (!SyncPolicy.opaqueId.matches(custody)) throw Refusal("AUTHORITY", "A public identifier is required.")
        credentials = CloudflareAccount(slotOf(base, slotProvider, "cloudflare-$custody", durability), http)
        destinations = DestinationStore(File(base, "destinations"), durability)
    }
    fun begin(registration: CloudflareRegistration, account: String, bucket: String, jurisdiction: String, accountWideConsent: Boolean): URI {
        val waiting = routed(base, slotProvider, durability)
        if (waiting != null && waiting != custody && NativeCloudflare(base, waiting, slotProvider, http, durability).status().phase == CloudflarePhase.WAITING) {
            throw Refusal("OAUTH_CUSTODY", "Finish or forget it first.")
        }
        val slot = route(base, slotProvider, durability)
        slot.write(JSONObject().put("schema", 1).put("custody", custody).toString().toByteArray(Charsets.UTF_8))
        return try { credentials.begin(registration, R2Destination("0".repeat(32), account, bucket, custody, jurisdiction), accountWideConsent) }
            catch (error: Exception) { if (routed(base, slotProvider, durability) == custody) slot.remove(); throw error }
    }

    fun complete(callback: URI): String {
        credentials.complete(callback)
        return approveDestination()
    }
    fun approveDestination(): String {
        val destination = credentials.approvedDestination()
        return destinations.approve { id -> destination.copy(id = id) }
    }
    fun status(): CloudflareStatus = credentials.status()
    fun approved(): R2Destination? = destinations.current().filterIsInstance<R2Destination>().singleOrNull { it.custody == custody }
    fun scope(): CloudflareScope = credentials.scope()
    fun bearer(destination: R2Destination): String = credentials.bearer(destination)
    fun forget(): CredentialForget {
        val outcome = credentials.forget()
        destinations.current().filter { it is R2Destination && it.custody == custody }.forEach { destinations.forget(it.id) }
        if (outcome.localRemoved && routed(base, slotProvider, durability) == custody) route(base, slotProvider, durability).remove()
        return outcome
    }
}
