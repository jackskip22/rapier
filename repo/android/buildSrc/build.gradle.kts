plugins { kotlin("jvm") version "2.4.21" }
repositories { google(); gradlePluginPortal() }
kotlin { jvmToolchain(17) }
dependencies {
    implementation(gradleApi())
    implementation("com.android.tools.build:gradle-api:9.3.1") {
        exclude(group = "com.android.tools.build", module = "gradle")
    }
}
