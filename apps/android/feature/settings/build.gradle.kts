plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.settings" }
dependencies {
    implementation(project(":core:push"))
    // The Promotions setting and its state, shared with the lists.
    implementation(project(":feature:mail-list"))
}
