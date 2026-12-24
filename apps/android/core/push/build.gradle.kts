plugins {
    id("plimail.android.library")
    id("plimail.hilt")
    alias(libs.plugins.kotlin.serialization)
}

/**
 * The Firebase project the app receives FCM pushes through, from Gradle properties (`-Pplimail.fcm.projectId=...`
 * or `~/.gradle/gradle.properties`), never from a google-services.json. All four or nothing: without them the
 * build still works and push is off (Réglages > Notifications says so).
 */
fun fcm(name: String): String {
    val value = providers.gradleProperty("plimail.fcm.$name").orNull.orEmpty().trim()
    require(value.all { it.isLetterOrDigit() || it in ":-_." }) { "plimail.fcm.$name has unexpected characters" }
    return "\"$value\""
}

android {
    namespace = "io.selfhostr.plimail.core.push"
    buildFeatures {
        buildConfig = true
    }
    defaultConfig {
        buildConfigField("String", "FCM_PROJECT_ID", fcm("projectId"))
        buildConfigField("String", "FCM_APPLICATION_ID", fcm("applicationId"))
        buildConfigField("String", "FCM_API_KEY", fcm("apiKey"))
        buildConfigField("String", "FCM_SENDER_ID", fcm("senderId"))
    }
}

dependencies {
    api(project(":core:network"))
    implementation(project(":core:ui"))
    implementation(libs.androidx.core.ktx)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.firebase.messaging)
    // The registration checked now and then without the app being opened.
    implementation(libs.work.runtime)
    testImplementation(project(":core:testing"))
    testImplementation(libs.junit4)
    testRuntimeOnly(libs.junit.vintage.engine)
    testImplementation(libs.robolectric)
    // The session a push finds refused in the background.
    testImplementation(project(":core:auth"))
}
