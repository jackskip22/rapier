package app.rapier.sync

import java.io.OutputStream
import java.nio.file.Files
import org.json.JSONArray
import org.json.JSONObject

fun main() {
    var checks = 0
    fun yes(value: Boolean, words: String) { check(value) { words }; checks++ }
    fun refused(code: String, action: () -> Unit) {
        try { action() } catch (error: Refusal) { yes(error.code == code, "Expected $code, received " + error.code); return }
        error("Expected $code")
    }
    val oldEnabled = BuildConfig.OUTBOX_ENABLED
    val oldClient = BuildConfig.GITHUB_CLIENT_ID
    val oldSlug = BuildConfig.GITHUB_APP_SLUG
    val oldApp = BuildConfig.GITHUB_APP_ID
    val root = Files.createTempDirectory("github-native-setup-").toFile()
    try {
        BuildConfig.GITHUB_CLIENT_ID = "Iv1.fixturepublicclient"
        BuildConfig.GITHUB_APP_SLUG = "rapier-fixture"
        BuildConfig.GITHUB_APP_ID = 73L
        val custody = "c".repeat(32)
        val place = PlainDestination("b".repeat(32), "github", custody, "Rapier", "d".repeat(32))
        val repository = GitHubRepository("owner/notes", 501, "R_fixture501", "main", 45, 97)
        val lock = Any(); val saved = HashMap<String, ByteArray>(); var reads = 0; var requests = 0
        fun slot(name: String) = object : CredentialSlot {
            override val monitor: Any get() = lock
            override fun read(): ByteArray? { reads++; return saved[name]?.copyOf() }
            override fun write(bytes: ByteArray) { saved[name] = bytes.copyOf() }
            override fun remove() { saved.remove(name)?.fill(0) }
        }
        val exchange = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
                requests++; error("Factory validation must precede provider requests")
            }
        }
        val github = GitHubSignIn(::slot, exchange)
        val destinations = PlainDestinations(root)
        BuildConfig.OUTBOX_ENABLED = false
        yes(NativeOAuthStorage.githubRegistration == null, "Public registration cannot enable the off build")
        refused("NOT_CONFIGURED") { NativeOAuthStorage.openGitHub(place, ::slot, exchange) }
        refused("NOT_CONFIGURED") { NativeOAuthStorage.approveGitHub(destinations, github, custody, ::slot, exchange) }
        yes(reads == 0 && requests == 0, "Off build refuses before private reads or provider traffic")
        BuildConfig.OUTBOX_ENABLED = true
        BuildConfig.GITHUB_CLIENT_ID = ""
        yes(NativeOAuthStorage.githubRegistration == null, "Partial public registration stays unavailable")
        BuildConfig.GITHUB_CLIENT_ID = "Iv1.fixturepublicclient"
        yes(NativeOAuthStorage.githubRegistration == GitHubRegistration("Iv1.fixturepublicclient", "rapier-fixture", 73), "Qualified public registration is exact")
        refused("AUTHORITY") { NativeOAuthStorage.openGitHub(place.copy(service = "drive"), ::slot, exchange) }
        refused("CREDENTIAL") { NativeOAuthStorage.openGitHub(place, ::slot, exchange) }
        val binding = GitHubBindingSlot(custody, slot(NativeOAuthStorage.githubBindingName(place.id)))
        binding.seal(GitHubPlainBinding(repository, place.folder, "REF_fixture"), false)
        refused("OAUTH_CUSTODY") { NativeOAuthStorage.openGitHub(place, ::slot, exchange) }
        fun encoded(selected: GitHubRepository) = JSONObject().put("name", selected.repository).put("id", selected.repositoryId)
            .put("nodeId", selected.repositoryNodeId).put("branch", selected.branch).put("installationId", selected.installationId).put("accountId", selected.accountId)
        val now = System.currentTimeMillis()
        val row = JSONObject().put("schema", 1).put("id", custody).put("client", "Iv1.fixturepublicclient").put("slug", "rapier-fixture").put("appId", 73)
            .put("folder", place.folder).put("phase", "selected").put("started", now).put("state", JSONObject.NULL).put("verifier", JSONObject.NULL)
            .put("installation", 45).put("access", "ghu_fixture").put("refresh", "ghr_fixture").put("expires", now + 3_600_000)
            .put("refreshExpires", now + 10_000_000).put("user", 11).put("account", 97).put("repository", encoded(repository)).put("retained", JSONArray())
        fun saveRow() { slot("github-plain-$custody").write(row.toString().toByteArray(Charsets.UTF_8)) }
        saveRow()
        NativeOAuthStorage.openGitHub(place, ::slot, exchange).use {
            yes(it.place() == JSONArray().put("github").put("501").put("main").put("Rapier").toString(), "Factory uses the exact sealed repository, branch and folder")
        }
        refused("AUTHORITY") { NativeOAuthStorage.openGitHub(place.copy(folder = "other"), ::slot, exchange) }
        refused("CREDENTIAL") { NativeOAuthStorage.openGitHub(place.copy(account = "e".repeat(32)), ::slot, exchange) }
        refused("AUTHORITY") { NativeOAuthStorage.openGitHub(place.copy(marker = ""), ::slot, exchange) }
        row.put("repository", encoded(repository.copy(repositoryId = 999))); saveRow()
        refused("AUTHORITY") { NativeOAuthStorage.openGitHub(place, ::slot, exchange) }
        row.put("repository", encoded(repository)); saveRow()
        refused("CREDENTIAL") { NativeOAuthStorage.openGitHub(place.copy(id = "a".repeat(32)), ::slot, exchange) }
        BuildConfig.OUTBOX_ENABLED = false
        refused("NOT_CONFIGURED") { NativeOAuthStorage.openGitHub(place, ::slot, exchange) }
        BuildConfig.OUTBOX_ENABLED = true
        val removed = github.forget(custody)
        yes(removed.localRemoved && !removed.revoked && removed.providerActionRequired, "Forget reports local removal and provider action")
        refused("OAUTH_CUSTODY") { NativeOAuthStorage.openGitHub(place, ::slot, exchange) }
        yes(requests == 0, "No mismatched or forgotten binding reached a provider")
        println(JSONObject().put("checks", checks).put("nativeFactory", true).put("androidUi", false).put("liveProvider", false))
    } finally {
        BuildConfig.OUTBOX_ENABLED = oldEnabled
        BuildConfig.GITHUB_CLIENT_ID = oldClient
        BuildConfig.GITHUB_APP_SLUG = oldSlug
        BuildConfig.GITHUB_APP_ID = oldApp
        root.deleteRecursively()
    }
}
