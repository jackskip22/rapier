package app.rapier.sync

import java.net.URI

class NativeOAuthStorage {
    companion object {
        private val registrations: Map<String, ProviderRegistration?> by lazy {
            fun read(client: String, redirect: String, make: (String, URI) -> ProviderRegistration) =
                if (client.isEmpty() || redirect.isEmpty()) null else try { make(client, URI(redirect)) } catch (_: Exception) { null }
            mapOf(
                "dropbox" to read(BuildConfig.DROPBOX_CLIENT_ID, BuildConfig.DROPBOX_REDIRECT) { c, r -> DropboxRegistration(c, r, true) },
                "onedrive" to read(BuildConfig.ONEDRIVE_CLIENT_ID, BuildConfig.ONEDRIVE_REDIRECT) { c, r -> ProviderRegistration(OAuthServices.ONEDRIVE, c, r) },
            )
        }
        fun registration(service: OAuthService<*>): ProviderRegistration? = registrations[service.id]

        val githubRegistration: GitHubRegistration?
            get() = if (!BuildConfig.OUTBOX_ENABLED || BuildConfig.GITHUB_CLIENT_ID.isEmpty() || BuildConfig.GITHUB_APP_SLUG.isEmpty() || BuildConfig.GITHUB_APP_ID <= 0L) null
                else try { GitHubRegistration(BuildConfig.GITHUB_CLIENT_ID, BuildConfig.GITHUB_APP_SLUG, BuildConfig.GITHUB_APP_ID) }
                catch (_: Refusal) { null }
        internal fun githubBindingName(id: String) = "github-binding-$id"

        internal fun openGitHub(place: PlainDestination, slot: (String) -> CredentialSlot, exchange: Exchange = SocketExchange()): GitHubPlainStore {
            CredentialAdmission.check()
            requireGitHub()
            if (place.service != "github") throw Refusal("AUTHORITY", "Choose the approved GitHub destination.")
            val binding = GitHubBindingSlot(place.account, slot(githubBindingName(place.id))).read()
                ?: throw Refusal("CREDENTIAL", "Forget the GitHub destination before setting up its missing binding again.")
            val github = GitHubSignIn(slot, exchange)
            if (binding.folder != place.folder || github.folder(place.account) != place.folder || github.selected(place.account) != binding.repository)
                throw Refusal("AUTHORITY", "The GitHub sign-in belongs to another repository or folder.")
            return GitHubPlainStore(binding.repository, binding.folder, { github.bearer(place.account, binding.repository, ordinary = true) }, exchange,
                approvedBranchId = binding.branchNodeId, approvedMarker = place.marker)
        }

        internal fun approveGitHub(places: PlainDestinations, github: GitHubSignIn, custody: String, slot: (String) -> CredentialSlot,
            exchange: Exchange = SocketExchange()): String {
            requireGitHub()
            val candidate = github.repositories(custody).single()
            val repository = github.select(custody, candidate.repositoryId)
            val folder = github.folder(custody)
            val prior = places.approved().firstOrNull { it.service == "github" && it.account == custody && it.folder == folder }
            val binding = prior?.let { GitHubBindingSlot(custody, slot(githubBindingName(it.id))).read()
                ?: throw Refusal("CREDENTIAL", "Forget the GitHub destination before setting up its missing binding again.") }
            if (binding != null && (binding.repository != repository || binding.folder != folder))
                throw Refusal("AUTHORITY", "Forget this GitHub destination before choosing another repository, branch or folder.")
            val store = GitHubPlainStore(repository, folder, { github.bearer(custody, repository) }, exchange,
                approvedBranchId = binding?.branchNodeId, approvedMarker = prior?.marker)
            val id = store.use {
                PlainPlaces.approve(places, "github", custody, folder, true, store) { approved, alreadyApproved ->
                    GitHubBindingSlot(custody, slot(githubBindingName(approved))).seal(
                        GitHubPlainBinding(repository, folder, store.provedBranchId()), alreadyApproved)
                }
            }
            github.approved(custody)
            return id
        }
        private fun requireGitHub() {
            if (githubRegistration == null) throw Refusal("NOT_CONFIGURED", "GitHub sign-in is not available in this version of Rapier Sync.")
        }
    }
}

