import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.kotlin.dsl.dependencies
import org.gradle.kotlin.dsl.project

/**
 * A screen module (`feature/<name>`): Compose, Hilt, ViewModel, navigation, the design system and the
 * generated client, plus Robolectric and Roborazzi for JVM screenshot tests.
 */
class AndroidFeatureConventionPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("plimail.android.compose")
        pluginManager.apply("plimail.hilt")
        pluginManager.apply("org.jetbrains.kotlin.plugin.serialization")
        pluginManager.apply("io.github.takahirom.roborazzi")
        dependencies {
            add("implementation", project(":core:designsystem"))
            add("implementation", project(":core:network"))
            add("implementation", project(":core:auth"))
            add("implementation", project(":core:ui"))
            add("implementation", libs.lib("androidx-lifecycle-runtime-compose"))
            add("implementation", libs.lib("androidx-lifecycle-viewmodel-compose"))
            add("implementation", libs.lib("androidx-navigation-compose"))
            add("implementation", libs.lib("hilt-navigation-compose"))
            add("implementation", libs.lib("kotlinx-serialization-json"))
            add("testImplementation", project(":core:testing"))
            add("testImplementation", libs.lib("junit4"))
            add("testRuntimeOnly", libs.lib("junit-vintage-engine"))
            add("testImplementation", libs.lib("robolectric"))
            add("testImplementation", libs.lib("roborazzi"))
            add("testImplementation", libs.lib("roborazzi-compose"))
            add("testImplementation", libs.lib("roborazzi-junit-rule"))
            add("testImplementation", libs.lib("compose-ui-test-junit4"))
        }
    }
}
