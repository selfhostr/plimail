plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.chat" }

dependencies {
    // The Photo Picker and the document picker (rememberLauncherForActivityResult).
    implementation(libs.androidx.activity.compose)
}
