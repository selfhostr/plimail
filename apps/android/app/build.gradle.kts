plugins {
    id("plimail.android.application")
    id("plimail.hilt")
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.roborazzi)
}

android {
    namespace = "io.selfhostr.plimail"
    defaultConfig {
        applicationId = "io.selfhostr.plimail"
        versionCode = 39
        versionName = "0.1.39"
        // The type of the phone's account that carries the contacts (feature/contacts, PhoneContacts): the app's own id, so that
        // two builds never take each other's.
        resValue("string", "phone_contacts_account_type", applicationId!!)
    }
    // The release key stays off the repository: a build that has to sign reads it from the environment
    // (PLIMAIL_KEYSTORE, PLIMAIL_KEYSTORE_PASSWORD, PLIMAIL_KEY_ALIAS, PLIMAIL_KEY_PASSWORD). Without it the
    // release APK comes out unsigned.
    val keystore = System.getenv("PLIMAIL_KEYSTORE")?.takeIf { it.isNotBlank() }
    if (keystore != null) {
        signingConfigs {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("PLIMAIL_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("PLIMAIL_KEY_ALIAS") ?: "plimail"
                keyPassword = System.getenv("PLIMAIL_KEY_PASSWORD") ?: System.getenv("PLIMAIL_KEYSTORE_PASSWORD")
            }
        }
    }
    // The libraries bring their texts in 85 languages: the four of Plimail stay. The app's English ones are the default
    // (`values`, what a phone in any other language reads): no filter touches them.
    // Android 13 offers the four in the app's language setting; `values` is the English one (res/resources.properties).
    androidResources {
        localeFilters += listOf("fr", "en", "de", "it")
        generateLocaleConfig = true
    }
    buildFeatures {
        // BuildConfig.VERSION_NAME for Réglages > À propos.
        buildConfig = true
    }
    buildTypes {
        // WebRTC and LiveKit ship a native library per CPU: keep the phones' (64 and 32 bit ARM) in release, and the
        // emulators' x86_64 in debug only. A bundle for the store splits per device on top of this.
        debug {
            ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
        }
        release {
            ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
            isMinifyEnabled = true
            // The resources no code names go with the code (res/raw/keep.xml: the sounds, named at run time).
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (keystore != null) signingConfig = signingConfigs.getByName("release")
        }
    }
}

dependencies {
    implementation(project(":core:designsystem"))
    implementation(project(":core:network"))
    implementation(project(":core:auth"))
    implementation(project(":core:ui"))
    implementation(project(":feature:login"))
    implementation(project(":feature:agenda"))
    implementation(project(":feature:mail-list"))
    implementation(project(":feature:contacts"))
    implementation(project(":feature:chat"))
    implementation(project(":feature:rooms"))
    implementation(project(":feature:settings"))
    implementation(project(":feature:mail-read"))
    implementation(project(":feature:compose"))
    implementation(project(":feature:assistant"))
    implementation(project(":feature:lock"))
    implementation(project(":core:push"))
    implementation(project(":core:database"))
    implementation(project(":feature:widgets"))
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.process)
    // FragmentActivity, for the biometric prompt of the lock screen.
    implementation(libs.androidx.biometric)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.hilt.navigation.compose)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)

    // Robolectric and Roborazzi, as in the feature modules: the screen transitions frame by frame.
    testImplementation(project(":core:testing"))
    testImplementation(libs.junit4)
    testRuntimeOnly(libs.junit.vintage.engine)
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.roborazzi.junit.rule)
    testImplementation(libs.compose.ui.test.junit4)
    // The tests start WorkManager themselves: Robolectric does not run the start-up provider.
    testImplementation(libs.work.runtime)

    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.compose.ui.test.junit4)
    androidTestImplementation(libs.okhttp.mockwebserver)
}

/**
 * Fails a minified build that lost the type of an answer: a class that R8 removed whole turns the `Response<T>` of its
 * Retrofit method into `Response<Object>`, and the request then fails before it is sent, in the release only (see
 * proguard-rules.pro). The types come from the Retrofit interfaces, written and generated; R8 lists what it removed, one
 * whole class per line without a colon.
 */
val checkReleaseApi by tasks.registering {
    val usage = layout.buildDirectory.file("outputs/mapping/release/usage.txt")
    val root = rootDir
    // Sources of every module, read as plain files: declared as an input they would tie this task to all the others.
    outputs.upToDateWhen { false }
    doLast {
        val file = usage.get().asFile
        if (!file.exists()) return@doLast
        val answer = Regex("Response<([A-Za-z0-9_.<> ,]+)>")
        val types = root.walkTopDown().filter { it.name.endsWith("Api.kt") && "/src/main/" in it.invariantSeparatorsPath }
            .map { it.readText() }.filter { "retrofit2.http" in it }.toList()
            .flatMap { text -> answer.findAll(text).flatMap { it.groupValues[1].split('<', '>', ',', ' ') } }
            .filter { it.isNotEmpty() }.map { it.substringAfterLast('.') }.toSet()
        check(types.size > 50) { "only ${types.size} types of answers found: the generated client moved?" }
        val removed = file.useLines { lines -> lines.filter { it.startsWith("io.selfhostr.plimail.") && !it.endsWith(":") }.toHashSet() }
        val lost = removed.filter { it.substringAfterLast('.') in types }
        check(lost.isEmpty()) { "R8 removed types of answers, their requests would fail; keep them in proguard-rules.pro: ${lost.sorted().joinToString()}" }
    }
}
tasks.matching { it.name == "minifyReleaseWithR8" }.configureEach { finalizedBy(checkReleaseApi) }
