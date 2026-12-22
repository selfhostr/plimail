plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.rooms" }

dependencies {
    // The media client of the voice rooms (Apache-2.0): kept behind RoomEngine, only LiveKitRoomEngine touches it.
    implementation(libs.livekit.android)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.core.ktx)
    implementation(libs.kotlinx.coroutines.android)
}
