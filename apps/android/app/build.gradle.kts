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
        versionCode = 28
        versionName = "0.1.28"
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
