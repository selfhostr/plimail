plugins { id("plimail.android.feature") }
android { namespace = "io.selfhostr.plimail.feature.rooms" }

dependencies {
    // The media client of the voice rooms (Apache-2.0): kept behind RoomEngine, only LiveKitRoomEngine touches it.
    implementation(libs.livekit.android)
    // Same commit as the one livekit-android names; written here so a LiveKit update cannot move it unnoticed.
    constraints {
        implementation(libs.audioswitch.fork) { version { strictly(libs.versions.audioswitch.fork.get()) } }
    }
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.core.ktx)
    // The app in front or not: the camera goes off with it.
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.kotlinx.coroutines.android)
}
