fun org.gradle.api.artifacts.Configuration.pinBuildDependencies() {
    resolutionStrategy.eachDependency {
        val version = if (requested.group == "org.jetbrains.kotlin") "2.4.21" else when ("${requested.group}:${requested.name}") {
            "org.apache.commons:commons-lang3" -> "3.21.0"
            "org.bitbucket.b_c:jose4j" -> "0.9.7"
            "org.bouncycastle:bcprov-jdk18on",
            "org.bouncycastle:bcpkix-jdk18on",
            "org.bouncycastle:bcutil-jdk18on" -> "1.86"
            "org.jdom:jdom2" -> "2.0.6.1"
            else -> null
        }
        if (version != null) useVersion(version)
    }
}
gradle.beforeProject {
    buildscript.configurations.configureEach { pinBuildDependencies() }
    if (rootProject.name == "buildSrc") configurations.configureEach { pinBuildDependencies() }
}
