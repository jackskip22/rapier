import org.gradle.api.DefaultTask
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.*
import rapier.build.ManifestPolicy

@CacheableTask
abstract class VerifyRapierManifest : DefaultTask() {
    @get:InputFile @get:PathSensitive(PathSensitivity.NONE)
    abstract val input: RegularFileProperty
    @get:OutputFile abstract val output: RegularFileProperty
    @get:Input abstract val side: Property<String>
    @get:Input abstract val applicationId: Property<String>
    @get:Input abstract val outboxEnabled: Property<Boolean>
    @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val backupRules: ConfigurableFileCollection

    init { outboxEnabled.convention(false) }

    @TaskAction fun verify() {
        val permissions = ManifestPolicy.verify(input.get().asFile, side.get(), applicationId.get(), outboxEnabled.get())
        val rules = backupRules.files.associateBy { it.name }
        require(rules.size == 2) { "Both canonical backup rules must be inputs" }
        val names = if (side.get() == "rapier") "rapier_backup.xml" to "rapier_transfer.xml" else "rapier_no_backup.xml" to "rapier_no_transfer.xml"
        ManifestPolicy.verifyBackup(rules.getValue(names.first), rules.getValue(names.second), side.get())
        output.get().asFile.apply { parentFile.mkdirs(); writeBytes(input.get().asFile.readBytes()) }
        logger.lifecycle("PASS merged manifest ${applicationId.get()}: ${permissions.sorted().joinToString()}")
    }
}
