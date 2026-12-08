plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.maillist" }

dependencies {
    implementation(project(":core:database"))
}
