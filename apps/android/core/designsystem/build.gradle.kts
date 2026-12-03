plugins {
    id("plimail.android.compose")
}

android {
    namespace = "io.selfhostr.plimail.core.designsystem"
}

dependencies {
    api(platform(libs.compose.bom))
    api(libs.compose.material3)
    api(libs.compose.ui)
}

// The parity test reads the web tokens from the repo.
tasks.withType<Test>().configureEach {
    systemProperty("plimail.tokensCss", rootProject.file("../../packages/tokens/src/tokens.css").absolutePath)
}
