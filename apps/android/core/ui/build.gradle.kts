plugins {
    id("plimail.android.compose")
    id("plimail.hilt")
}

android {
    namespace = "io.selfhostr.plimail.core.ui"
}

dependencies {
    implementation(project(":core:designsystem"))
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.androidx.lifecycle.runtime.compose)
    testImplementation(project(":core:testing"))
    testImplementation(libs.kotlinx.coroutines.test)
}
