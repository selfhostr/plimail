plugins {
    id("plimail.android.library")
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
}
