plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.contacts" }
dependencies {
    // The contacts shown in the phone follow in the background (PhoneContactsWork).
    implementation(libs.work.runtime)
}
