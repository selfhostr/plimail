plugins {
    id("plimail.android.application")
    id("plimail.hilt")
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "io.selfhostr.plimail"
    defaultConfig {
        applicationId = "io.selfhostr.plimail"
        versionCode = 2
        versionName = "0.2.0"
    }
    buildFeatures {
        // BuildConfig.VERSION_NAME for Réglages > À propos.
        buildConfig = true
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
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
    implementation(project(":feature:tasks"))
    implementation(project(":feature:settings"))
    implementation(project(":feature:mail-read"))
    implementation(project(":feature:compose"))
    implementation(project(":feature:assistant"))
    implementation(project(":feature:lock"))
    implementation(project(":core:push"))
    implementation(project(":core:database"))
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

    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.compose.ui.test.junit4)
    androidTestImplementation(libs.okhttp.mockwebserver)
}
