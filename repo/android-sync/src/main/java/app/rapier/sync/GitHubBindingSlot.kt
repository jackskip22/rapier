package app.rapier.sync

import org.json.JSONObject

internal data class GitHubPlainBinding(val repository: GitHubRepository, val folder: String, val branchNodeId: String) {
    init {
        val parts = plainFolder(folder)
        if (parts.joinToString("/") != folder || parts.any { it.equals(".git", true) } || !GitHubRepository.NODE.matches(branchNodeId))
            throw Refusal("AUTHORITY", "The approved GitHub folder or branch identity is unreadable.")
    }
}

internal class GitHubBindingSlot(private val custody: String, private val slot: CredentialSlot) {
    init {
        if (!SyncPolicy.opaqueId.matches(custody)) throw Refusal("AUTHORITY", "A public GitHub custody identifier is required.")
    }
    fun read(): GitHubPlainBinding? = synchronized(slot.monitor) {
        val bytes = slot.read() ?: return@synchronized null
        try {
            val body = JSONObject(String(bytes, Charsets.UTF_8))
            if (body.keys().asSequence().toSet() != setOf("schema", "service", "custody", "repository", "folder", "branchNodeId") ||
                body.opt("schema") != 1 || body.opt("service") != "github" || body.opt("custody") != custody) damaged()
            val repository = body.getJSONObject("repository")
            if (repository.keys().asSequence().toSet() != setOf("name", "id", "nodeId", "branch", "installationId", "accountId")) damaged()
            GitHubPlainBinding(GitHubRepository(repository.getString("name"),
                GitHubRepository.id(repository.opt("id")) ?: damaged(), repository.getString("nodeId"), repository.getString("branch"),
                GitHubRepository.id(repository.opt("installationId")) ?: damaged(), GitHubRepository.id(repository.opt("accountId")) ?: damaged()),
                body.getString("folder"), body.getString("branchNodeId"))
        } catch (_: Exception) { damaged() }
        finally { bytes.fill(0) }
    }
    private fun damaged(): Nothing = throw Refusal("CREDENTIAL", "The saved GitHub binding could not be read. Forget it before setting it up again.")
    private fun encoded(binding: GitHubPlainBinding): ByteArray {
        val repository = binding.repository
        return JSONObject().put("schema", 1).put("service", "github").put("custody", custody)
            .put("repository", JSONObject().put("name", repository.repository).put("id", repository.repositoryId)
                .put("nodeId", repository.repositoryNodeId).put("branch", repository.branch)
                .put("installationId", repository.installationId).put("accountId", repository.accountId))
            .put("folder", binding.folder).put("branchNodeId", binding.branchNodeId).toString().toByteArray(Charsets.UTF_8)
    }
    fun seal(binding: GitHubPlainBinding, alreadyApproved: Boolean) = synchronized(slot.monitor) {
        val old = read()
        if (old == null && alreadyApproved) throw Refusal("CREDENTIAL", "Forget the GitHub destination before restoring its missing binding.")
        if (old != null && old != binding) throw Refusal("AUTHORITY", "Forget this GitHub destination before choosing another repository, branch or folder.")
        if (old == binding) return@synchronized
        val bytes = encoded(binding)
        try {
            slot.write(bytes)
            val saved = slot.read()
            try {
                if (saved == null || !saved.contentEquals(bytes)) throw Refusal("STORAGE", "The GitHub binding was not committed.")
            } finally { saved?.fill(0) }
        } finally { bytes.fill(0) }
    }
}

