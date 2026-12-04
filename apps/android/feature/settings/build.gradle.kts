plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.settings" }
dependencies { implementation(project(":core:push")) }
