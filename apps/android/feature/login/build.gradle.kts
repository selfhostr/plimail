plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.login" }

dependencies {
    // The QR scan: CameraX (Apache-2.0) for the preview and the frames, ZXing core (Apache-2.0) to decode them.
    // ML Kit is not used: its bundled model is under Google's ML Kit terms, not an OSI licence.
    implementation(libs.androidx.activity.compose)
    implementation(libs.camera.camera2)
    implementation(libs.camera.lifecycle)
    implementation(libs.camera.view)
    implementation(libs.zxing.core)
}
