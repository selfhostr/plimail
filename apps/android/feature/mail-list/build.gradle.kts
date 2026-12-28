plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.maillist" }

dependencies {
    implementation(project(":core:database"))
    // The mail kept on the phone goes on in the background (OfflineWork).
    implementation(libs.work.runtime)
    implementation(libs.kotlinx.coroutines.android)
}
