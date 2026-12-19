pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
apply(from = "build-dependency-pins.settings.gradle.kts")
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "rapier"
include(":app")
val watercolor = providers.gradleProperty("rapierApp").orElse("rapier").get() == "watercolor"
if (!watercolor) {
    include(":plugins")
    include(":document")
    include(":presets")
    include(":drawing")
    include(":notes")
    include(":jxlcomplete")
    include(":borders")
    include(":letters")
    include(":ocr")
    include(":elementsac")
    include(":elementsdn")
    include(":elementsoz")
}

if (!watercolor) {
    include(":sync")
    project(":sync").projectDir = file("../android-sync")

}

val assetPackBoundary =
    "Android asset-pack boundary refused: nothing downloads before a person's action, and a share or an opened Converter counts as one. " +
    "Nothing may download at install, at start, from the widget, or in the background. " +
    "Automatic packs (fast-follow and install-time) are forbidden, the widget lives in the base app, and only on-demand asset packs are allowed."

gradle.projectsEvaluated {
    val forbiddenProjects = setOf(":widget")
    val forbiddenPacks = setOf("rapierwidget")
    val verifiedAssetPacks = mutableMapOf<String, String>()
    for (project in rootProject.subprojects) {
        if (project.path in forbiddenProjects) {
            throw org.gradle.api.GradleException("$assetPackBoundary (${project.path} must live in :app base assets, never an asset pack)")
        }
        val extension = project.extensions.findByName("assetPack")
        if (project.plugins.hasPlugin("com.android.asset-pack") || extension != null) {
            if (extension == null) {
                throw org.gradle.api.GradleException("$assetPackBoundary (${project.path} is missing its assetPack extension)")
            }
            val packName = (extension.javaClass.getMethod("getPackName").invoke(extension) as? org.gradle.api.provider.Property<*>)
                ?.orNull?.toString().orEmpty()
            val dynamicDelivery = extension.javaClass.getMethod("getDynamicDelivery").invoke(extension)
            val deliveryType = (dynamicDelivery.javaClass.getMethod("getDeliveryType").invoke(dynamicDelivery) as? org.gradle.api.provider.Property<*>)
                ?.orNull?.toString().orEmpty()
            if (packName.isBlank() || packName in forbiddenPacks) {
                throw org.gradle.api.GradleException("$assetPackBoundary (${project.path} packName='$packName')")
            }
            if (deliveryType != "on-demand") {
                throw org.gradle.api.GradleException("$assetPackBoundary (${project.path} packName='$packName' deliveryType='${deliveryType.ifEmpty { "unset" }}')")
            }
            verifiedAssetPacks[project.path] = packName
        }
    }
    for (project in rootProject.subprojects) {
        val androidExt = project.extensions.findByName("android") ?: continue
        val method = androidExt.javaClass.methods.firstOrNull { it.name == "getAssetPacks" && it.parameterCount == 0 } ?: continue
        val declared = (method.invoke(androidExt) as? Collection<*>)?.map { it.toString() }.orEmpty()
        for (packPath in declared) {
            if (packPath in forbiddenProjects || packPath !in verifiedAssetPacks) {
                throw org.gradle.api.GradleException("$assetPackBoundary (${project.path} declares unverified or automatic assetPack '$packPath')")
            }
        }
    }
}
