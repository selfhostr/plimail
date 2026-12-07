plugins {
    id("plimail.android.library")
    id("plimail.hilt")
}

android {
    namespace = "io.selfhostr.plimail.core.database"
}

dependencies {
    implementation(libs.room.runtime)
    ksp(libs.room.compiler)
    implementation(libs.kotlinx.coroutines.core)
    // Room on the JVM needs an Android SQLite: Robolectric's, through JUnit 4 (the vintage engine).
    testImplementation(libs.junit4)
    testRuntimeOnly(libs.junit.vintage.engine)
    testImplementation(libs.robolectric)
}
