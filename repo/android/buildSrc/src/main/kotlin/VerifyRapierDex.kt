import javax.inject.Inject
import java.io.File
import com.android.build.api.artifact.ArtifactTransformationRequest
import org.gradle.api.DefaultTask
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.FileSystemOperations
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.*
import rapier.build.AssetPackPolicy
import rapier.build.DexReferences

@CacheableTask
abstract class VerifyRapierApk @Inject constructor(private val files: FileSystemOperations) : DefaultTask() {
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val input: DirectoryProperty
    @get:OutputDirectory abstract val output: DirectoryProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.NONE)
    abstract val mergedManifest: RegularFileProperty
    @get:Classpath abstract val platformJars: ConfigurableFileCollection
    @get:Input abstract val billingTelemetry: Property<Boolean>
    @get:Internal abstract val transformation: Property<ArtifactTransformationRequest<VerifyRapierApk>>

    @TaskAction fun verify() {
        val apks = input.get().asFile.walkTopDown().filter { it.isFile && it.extension == "apk" }.toList()
        require(apks.isNotEmpty()) { "The release APK artifact is empty" }
        for (apk in apks) {
            val scan = DexReferences.scan(apk, platformJars.files, billingTelemetry.get(), mergedManifest.get().asFile)
            scan.lines(apk.name).forEach(logger::lifecycle)
            scan.requireClosed()
        }
        files.sync { spec -> spec.from(input); spec.into(output) }
        transformation.get().submit(this) { artifact ->
            output.get().asFile.resolve(File(artifact.outputFile).relativeTo(input.get().asFile))
        }
    }
}

@CacheableTask
abstract class VerifyRapierBundle : DefaultTask() {
    @get:InputFile @get:PathSensitive(PathSensitivity.NONE)
    abstract val input: RegularFileProperty
    @get:OutputFile abstract val output: RegularFileProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.NONE)
    abstract val mergedManifest: RegularFileProperty
    @get:Classpath abstract val platformJars: ConfigurableFileCollection
    @get:Input abstract val billingTelemetry: Property<Boolean>
    @get:Input abstract val baseBudget: Property<Long>
    @get:Input abstract val baseCeiling: Property<Long>

    @TaskAction fun verify() {
        val bundle = input.get().asFile
        val manifestFile = mergedManifest.get().asFile
        val scan = DexReferences.scan(bundle, platformJars.files, billingTelemetry.get(), manifestFile)
        scan.lines(bundle.name).forEach(logger::lifecycle)
        scan.requireClosed()
        val applicationId = AssetPackPolicy.manifestPackage(manifestFile)
        AssetPackPolicy.verifyBundle(bundle, applicationId).forEach(logger::lifecycle)
        val base = java.util.zip.ZipFile(bundle).use { zip ->
            zip.entries().asSequence().filter { it.name.startsWith("base/") }.sumOf { it.compressedSize }
        }
        require(baseBudget.get() <= baseCeiling.get()) { "The base warning must not exceed its ceiling" }
        logger.lifecycle("${bundle.name}: base module ${"%,d".format(base)} B stored, warning ${"%,d".format(baseBudget.get())} B, ceiling ${"%,d".format(baseCeiling.get())} B")
        if (base >= baseBudget.get()) logger.warn("The base module reached its ${"%,d".format(baseBudget.get())} B size budget")
        if (base > baseCeiling.get()) logger.warn(
            "The base module is ${"%,d".format(base)} B, above the ${"%,d".format(baseCeiling.get())} B reference; owner-approved size report only",
        )
        output.get().asFile.apply { parentFile.mkdirs(); bundle.copyTo(this, overwrite = true) }
    }
}
