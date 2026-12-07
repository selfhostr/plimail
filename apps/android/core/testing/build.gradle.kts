plugins {
    id("plimail.android.compose")
}

android {
    namespace = "io.selfhostr.plimail.core.testing"
}

dependencies {
    api(project(":core:network"))
    api(project(":core:database"))
    api(platform(libs.junit.bom))
    api(libs.junit.jupiter)
    api(libs.kotlinx.coroutines.test)
    api(libs.turbine)
    api(libs.okhttp.mockwebserver)
    api(platform(libs.compose.bom))
    api(libs.compose.ui.test)
    api(libs.compose.ui)
}
