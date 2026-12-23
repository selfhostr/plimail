plugins {
    id("plimail.android.compose")
    id("plimail.hilt")
}

android {
    namespace = "io.selfhostr.plimail.core.ui"
}

dependencies {
    implementation(project(":core:designsystem"))
    implementation(libs.androidx.core.ktx)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.androidx.lifecycle.runtime.compose)
    testImplementation(project(":core:testing"))
    // The channels are checked on a Robolectric device (JUnit 4 through the vintage engine).
    testImplementation(libs.junit4)
    testRuntimeOnly(libs.junit.vintage.engine)
    testImplementation(libs.robolectric)
    testImplementation(libs.kotlinx.coroutines.test)
}
