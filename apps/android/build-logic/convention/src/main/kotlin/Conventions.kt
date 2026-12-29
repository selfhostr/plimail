import com.android.build.api.dsl.CommonExtension
import com.android.build.api.variant.AndroidComponentsExtension
import com.android.build.api.variant.HasUnitTestBuilder
import org.gradle.api.JavaVersion
import org.gradle.api.Project
import org.gradle.api.artifacts.VersionCatalog
import org.gradle.api.artifacts.VersionCatalogsExtension
import org.gradle.api.tasks.testing.Test
import org.gradle.kotlin.dsl.dependencies
import org.gradle.kotlin.dsl.getByType
import org.gradle.kotlin.dsl.withType
import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.dsl.KotlinAndroidProjectExtension

internal val Project.libs: VersionCatalog
    get() = extensions.getByType<VersionCatalogsExtension>().named("libs")

internal fun VersionCatalog.lib(alias: String) = findLibrary(alias).get()

internal object Sdk {
    const val MIN = 26
    const val COMPILE = 36
    const val TARGET = 36
}

/** Shared Android and Kotlin settings of every module, plus JUnit 5 for the JVM unit tests. */
internal fun Project.configureAndroidKotlin(android: CommonExtension<*, *, *, *, *, *>) {
    android.apply {
        compileSdk = Sdk.COMPILE
        defaultConfig.minSdk = Sdk.MIN
        defaultConfig.testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        compileOptions {
            sourceCompatibility = JavaVersion.VERSION_17
            targetCompatibility = JavaVersion.VERSION_17
        }
        testOptions.unitTests.isIncludeAndroidResources = true
        testOptions.unitTests.isReturnDefaultValues = true
        sourceSets.getByName("test").resources.srcDir(rootDir.resolve("build-logic/test-resources"))
        lint {
            warningsAsErrors = false
            abortOnError = true
            checkDependencies = true
            disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion")
        }
        packaging.resources.excludes += setOf("/META-INF/{AL2.0,LGPL2.1}", "/META-INF/LICENSE*")
    }
    extensions.getByType<KotlinAndroidProjectExtension>().compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
        allWarningsAsErrors.set(false)
    }
    tasks.withType<Test>().configureEach {
        useJUnitPlatform()
        // The tests read the app in French, the language it is written in (`values-fr`); Robolectric takes it from test-resources.
        systemProperty("user.language", "fr")
        systemProperty("user.country", "FR")
    }
    // JVM tests run on the debug variant only (the Compose test manifest is debug only); release is linted
    // and built, not unit tested twice.
    extensions.getByType(AndroidComponentsExtension::class.java).beforeVariants { variant ->
        if (variant.buildType == "release") (variant as? HasUnitTestBuilder)?.enableUnitTest = false
    }
    dependencies {
        add("testImplementation", platform(libs.lib("junit-bom")))
        add("testImplementation", libs.lib("junit-jupiter"))
        add("testRuntimeOnly", libs.lib("junit-platform-launcher"))
        add("testImplementation", libs.lib("kotlinx-coroutines-test"))
        add("testImplementation", libs.lib("turbine"))
        // A module that adds instrumented tests (src/androidTest) needs the runner on the device.
        add("androidTestImplementation", libs.lib("androidx-test-runner"))
        add("androidTestImplementation", libs.lib("androidx-test-ext-junit"))
    }
}

/** Compose on a module: compiler plugin, BOM, Material 3 and tooling. */
internal fun Project.configureCompose(android: CommonExtension<*, *, *, *, *, *>) {
    pluginManager.apply("org.jetbrains.kotlin.plugin.compose")
    android.buildFeatures.compose = true
    dependencies {
        val bom = platform(libs.lib("compose-bom"))
        add("implementation", bom)
        add("androidTestImplementation", bom)
        add("testImplementation", bom)
        add("implementation", libs.lib("compose-ui"))
        add("implementation", libs.lib("compose-ui-graphics"))
        add("implementation", libs.lib("compose-material3"))
        add("implementation", libs.lib("compose-ui-tooling-preview"))
        add("debugImplementation", libs.lib("compose-ui-tooling"))
        add("debugImplementation", libs.lib("compose-ui-test-manifest"))
    }
}
