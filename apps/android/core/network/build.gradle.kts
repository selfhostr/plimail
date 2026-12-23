import org.openapitools.generator.gradle.plugin.tasks.GenerateTask

plugins {
    id("plimail.android.library")
    id("plimail.hilt")
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.openapi.generator)
}

android {
    namespace = "io.selfhostr.plimail.core.network"
}

// ---- Client generation: everything about it is here. ----------------------------------------------------
// openapi-generator 7.28 (`kotlin`, `jvm-retrofit2`, kotlinx.serialization, coroutines) with
// `generateOneOfAnyOfWrappers`, the combination checked on the contract side by
// `packages/contract/scripts/kotlin-client.sh`: a union is a sealed type; its decoder is ours
// (`openapi-templates/anyof_class.mustache`).

/**
 * The tags of the contract whose operations get a generated API (`<Tag>Api`): the V1 groups a phone uses
 * (no admin, no V1.1 routes). A screen that needs another group adds its tag here.
 */
val apiTags = listOf(
    "auth", "accounts", "mail", "mailSend", "search", "sync", "notifications",
    "calendar", "contacts", "addressBooks", "tasks", "signatures", "senderFavicons", "system", "ai", "push",
    "rules", "labels", "autoreply", "oauth",
)

/**
 * The OpenAPI file the client is generated from: `packages/contract/openapi.json`, written from the zod contract
 * by `pnpm --filter @plimail/contract openapi` (never by hand; CI checks it is fresh).
 * `-Pplimail.openapi=<path>` forces a file.
 */
val repoSpec = rootProject.layout.projectDirectory.file("../../packages/contract/openapi.json").asFile
val specFile: File = providers.gradleProperty("plimail.openapi").map { file(it) }.orNull ?: repoSpec

val preparedSpec = layout.buildDirectory.file("openapi/prepared.json")
val generatedDir = layout.buildDirectory.dir("generated/openapi")

val prepareApiSpec = tasks.register<PrepareOpenApiSpec>("prepareApiSpec") {
    description = "Filters the OpenAPI spec to the tags in use."
    group = "openapi"
    source.set(specFile)
    tags.set(apiTags)
    output.set(preparedSpec)
}

val generateApiClient = tasks.register<GenerateTask>("generateApiClient") {
    description = "Generates the Kotlin client of the Plimail API from the OpenAPI spec."
    group = "openapi"
    dependsOn(prepareApiSpec)
    inputs.file(preparedSpec)
    generatorName.set("kotlin")
    library.set("jvm-retrofit2")
    // Two partials overridden: `Patch<T>` for the properties `PrepareOpenApiSpec` marks `x-plimail-patch`, and the
    // decoder of a union, which takes the branch the answer is (`x-plimail-union`, `Union.kt`).
    templateDir.set(layout.projectDirectory.dir("openapi-templates").asFile.absolutePath)
    inputs.dir(layout.projectDirectory.dir("openapi-templates"))
    inputSpec.set(preparedSpec.get().asFile.absolutePath)
    outputDir.set(generatedDir.get().asFile.absolutePath)
    packageName.set("io.selfhostr.plimail.api")
    apiPackage.set("io.selfhostr.plimail.api.endpoints")
    modelPackage.set("io.selfhostr.plimail.api.models")
    cleanupOutput.set(true)
    validateSpec.set(true)
    generateApiTests.set(false)
    generateModelTests.set(false)
    generateApiDocumentation.set(false)
    generateModelDocumentation.set(false)
    globalProperties.set(mapOf("apis" to "", "models" to "", "supportingFiles" to "CollectionFormats.kt"))
    // A free-form value (`z.unknown()`, a record of unknown) is a JsonElement, as the spec's description says.
    // UUIDs stay strings: no contextual serializer to register, and ids are opaque to the app.
    typeMappings.set(mapOf("AnyType" to "JsonElement", "UUID" to "kotlin.String"))
    importMappings.set(mapOf("JsonElement" to "kotlinx.serialization.json.JsonElement"))
    configOptions.set(
        mapOf(
            "serializationLibrary" to "kotlinx_serialization",
            "useCoroutines" to "true",
            "omitGradleWrapper" to "true",
            "omitGradlePluginVersions" to "true",
            "enumPropertyNaming" to "UPPERCASE",
            "sourceFolder" to "src/main/kotlin",
            "dateLibrary" to "string",
            "generateOneOfAnyOfWrappers" to "true",
        ),
    )
    logToStderr.set(false)
    // A free-form object body (`auth.patchPreferences`) is a `Map<String, JsonElement?>`, which Kotlin compiles
    // to `Map<String, ? extends JsonElement>`: Retrofit refuses a wildcard. `@JvmSuppressWildcards` keeps it out.
    val apiDir = generatedDir.map { it.dir("src/main/kotlin/io/selfhostr/plimail/api/endpoints") }
    doLast {
        apiDir.get().asFile.listFiles { f -> f.extension == "kt" }?.forEach { f ->
            val text = f.readText()
            val fixed = text.replace("@Body requestBody: kotlin.collections.Map<", "@Body requestBody: @JvmSuppressWildcards kotlin.collections.Map<")
            if (fixed != text) f.writeText(fixed)
        }
    }
}

android.sourceSets["main"].java.srcDir(generatedDir.map { it.dir("src/main/kotlin") })
tasks.named("preBuild") { dependsOn(generateApiClient) }

dependencies {
    api(libs.okhttp)
    api(libs.retrofit)
    api(libs.kotlinx.serialization.json)
    implementation(libs.retrofit.scalars)
    implementation(libs.retrofit.kotlinx.serialization)
    implementation(libs.okhttp.logging)
    implementation(libs.kotlinx.coroutines.core)
    testImplementation(project(":core:testing"))
}
