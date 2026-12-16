plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.mailread" }

dependencies {
    // FileProvider, to open a downloaded attachment in another app.
    implementation(libs.androidx.core.ktx)
    implementation(project(":core:database"))
    // "Assistant" on the open message: summarize, write a reply, translate, ask.
    implementation(project(":feature:assistant"))
    // The sender's icon in the top line, from the same session cache as the list's rows.
    implementation(project(":feature:mail-list"))
}
