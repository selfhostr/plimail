plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.agenda" }
dependencies {
    // NotificationCompat, for the reminders.
    implementation(libs.androidx.core.ktx)
}
