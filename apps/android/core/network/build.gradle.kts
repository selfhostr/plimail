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
// The spec workarounds live only in `prepareApiSpec` (build-logic/PrepareOpenApiSpec.kt) and the type mappings
// below: when the contract fixes a limit, drop the matching step, nothing else changes.

/**
 * The tags of the contract whose operations get a generated API (`<Tag>Api`): the V1 groups a phone uses
 * (no admin, no V1.1 routes). A screen that needs another group adds its tag here.
 */
val apiTags = listOf(
    "auth", "accounts", "mail", "mailSend", "mailTransfer", "search", "sync", "notifications",
    "calendar", "contacts", "addressBooks", "tasks", "signatures", "senderFavicons", "system",
)

/** Operations this app calls that must be in the spec: picks the repo file once it has them. */
val requiredOperations = listOf("auth_deviceLogin")

/**
 * The OpenAPI file the client is generated from. `packages/contract/openapi.json` is written from the zod
 * contract by `pnpm --filter @plimail/contract openapi` (never by hand; CI checks it is fresh). Until that file
 * has every operation of [requiredOperations] (the device routes of #426), the build uses
 * `openapi/plimail.snapshot.json`: the same script run on main (9a9fc6aa) with the contract of #426. Delete
 * the snapshot once #426 is merged.
 * `-Pplimail.openapi=<path>` forces a file.
 */
val repoSpec = rootProject.layout.projectDirectory.file("../../packages/contract/openapi.json").asFile
val snapshotSpec = layout.projectDirectory.file("openapi/plimail.snapshot.json").asFile
val specFile: File = providers.gradleProperty("plimail.openapi").map { file(it) }.orNull
    ?: repoSpec.takeIf { f -> f.isFile && f.readText().let { t -> requiredOperations.all { "\"$it\"" in t } } }
    ?: snapshotSpec

val preparedSpec = layout.buildDirectory.file("openapi/prepared.json")
val generatedDir = layout.buildDirectory.dir("generated/openapi")

val prepareApiSpec = tasks.register<PrepareOpenApiSpec>("prepareApiSpec") {
    description = "Filters the OpenAPI spec to the tags in use and works around generator limits."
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
    inputSpec.set(preparedSpec.get().asFile.absolutePath)
    outputDir.set(generatedDir.get().asFile.absolutePath)
    packageName.set("io.selfhostr.plimail.api")
    apiPackage.set("io.selfhostr.plimail.api.endpoints")
    modelPackage.set("io.selfhostr.plimail.api.models")
    cleanupOutput.set(true)
    validateSpec.set(false)
    generateApiTests.set(false)
    generateModelTests.set(false)
    generateApiDocumentation.set(false)
    generateModelDocumentation.set(false)
    globalProperties.set(mapOf("apis" to "", "models" to "", "supportingFiles" to "CollectionFormats.kt"))
    // A free-form value (`z.unknown()`, a record of unknown, a union that is not of objects) is a JsonElement.
    // UUIDs and URIs stay strings: no contextual serializer to register, and ids are opaque to the app.
    typeMappings.set(
        mapOf("AnyType" to "JsonElement", "kotlin.Any" to "JsonElement", "UUID" to "kotlin.String", "URI" to "kotlin.String"),
    )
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
        ),
    )
    logToStderr.set(false)
    // The generator does not always import a type mapping (JsonElement); add the import where it is used.
    // Retrofit refuses `@Body` on `@DELETE` ("Non-body HTTP method cannot contain @Body") and the generator
    // writes it for a DELETE with a body (`calendar.deleteEvent`, `auth.removeLockPin`): use `@HTTP` there.
    doLast {
        val deleteWithBody = Regex("""@DELETE\("([^"]+)"\)(\s+suspend fun [^\n]*@Body )""")
        generatedDir.get().asFile.walk().filter { it.extension == "kt" }.forEach { f ->
            var text = f.readText()
            if ("JsonElement" in text && "import kotlinx.serialization.json.JsonElement" !in text) {
                text = text.replaceFirst(Regex("(?m)^package .*$"), "$0\n\nimport kotlinx.serialization.json.JsonElement")
            }
            text = deleteWithBody.replace(text) { m -> "@HTTP(method = \"DELETE\", path = \"${m.groupValues[1]}\", hasBody = true)${m.groupValues[2]}" }
            f.writeText(text)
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
