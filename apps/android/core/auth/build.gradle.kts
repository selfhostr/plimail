plugins {
    id("plimail.android.library")
    id("plimail.hilt")
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "io.selfhostr.plimail.core.auth"
}

dependencies {
    api(project(":core:network"))
    implementation(libs.androidx.core.ktx)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.androidx.biometric)
    testImplementation(project(":core:testing"))
}
