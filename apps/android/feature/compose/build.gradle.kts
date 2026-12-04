plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.compose" }

dependencies {
    // The system file and photo pickers (rememberLauncherForActivityResult).
    implementation(libs.androidx.activity.compose)
}
