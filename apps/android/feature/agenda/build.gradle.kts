plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.agenda" }
dependencies {
    // Whether the notifications may say what they are about.
    implementation(project(":core:push"))
    // NotificationCompat, for the reminders.
    implementation(libs.androidx.core.ktx)
}
