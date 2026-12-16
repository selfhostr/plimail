plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.widgets" }
dependencies {
    // The agenda widgets of the home screen (Jetpack Glance) and their periodic read of the server (WorkManager).
    implementation(libs.glance.appwidget)
    implementation(libs.work.runtime)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.core.ktx)
    implementation(libs.kotlinx.coroutines.android)
}
