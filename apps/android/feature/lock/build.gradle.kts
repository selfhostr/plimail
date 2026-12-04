plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.lock" }
dependencies {
    implementation(libs.androidx.biometric)
}
