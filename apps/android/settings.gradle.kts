pluginManagement {
    includeBuild("build-logic")
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // LiveKit's audio routing comes from a fork of Twilio's AudioSwitch (Apache-2.0) that only JitPack serves.
        maven("https://jitpack.io") {
            content { includeGroup("com.github.davidliu") }
        }
    }
}

rootProject.name = "plimail-android"

include(":app")
include(":core:designsystem")
include(":core:network")
include(":core:auth")
include(":core:testing")
include(":core:ui")
include(":feature:login")
include(":feature:agenda")
include(":feature:mail-list")
include(":feature:contacts")
include(":feature:chat")
include(":feature:rooms")
include(":feature:settings")
include(":feature:mail-read")
include(":feature:compose")
include(":feature:assistant")
include(":feature:lock")
include(":core:push")
include(":core:database")
include(":feature:widgets")
