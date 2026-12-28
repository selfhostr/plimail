plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.chat" }

dependencies {
    // The voice rooms section of the list (the rooms themselves live in their own module).
    implementation(project(":feature:rooms"))
    // The Photo Picker and the document picker (rememberLauncherForActivityResult).
    implementation(libs.androidx.activity.compose)
    // A share is sent even when the app is closed, and tried again when the network returns (ShareWork).
    implementation(libs.work.runtime)
    implementation(libs.androidx.core.ktx)
    implementation(libs.kotlinx.coroutines.android)
}
