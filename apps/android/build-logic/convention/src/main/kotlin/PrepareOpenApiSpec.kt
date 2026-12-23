import groovy.json.JsonOutput
import groovy.json.JsonSlurper
import org.gradle.api.DefaultTask
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.ListProperty
import org.gradle.api.tasks.CacheableTask
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.OutputFile
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction

/**
 * Prepares the OpenAPI file written from `packages/contract` for openapi-generator's Kotlin client
 * (`jvm-retrofit2` with `generateOneOfAnyOfWrappers`), which since #442 takes the spec as it is otherwise:
 *
 * 1. Keeps the operations whose tag is in [tags] (the groups a phone uses), then only the schemas they reach.
 * 2. A query parameter that is one value or a list of them (`anyOf [X, array of X]`, `?exclude=a&exclude=b`)
 *    becomes the list: the generator writes the union as a sealed wrapper that Retrofit can only send with
 *    `toString()` (`StringValue(value=a)`), while a list is sent as one `name=value` per item.
 * 3. An optional nullable property of a PATCH request body gets `x-plimail-patch: true`, which
 *    `core/network/openapi-templates/data_class_opt_var.mustache` types as `Patch<T>` (absent, `null` or a
 *    value) instead of `T? = null`, which cannot send the `null` that clears a field. The same goes for the PUT
 *    routes of [PARTIAL_PUTS], which are partial updates too (a field left out keeps its value, `null` clears it).
 * 4. A property of an answer that older servers do not send ([ADDED_LATER]) is optional: the app also talks to them,
 *    and without this one missing field would make the whole answer unreadable.
 */
@CacheableTask
abstract class PrepareOpenApiSpec : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val source: RegularFileProperty

    @get:Input
    abstract val tags: ListProperty<String>

    @get:OutputFile
    abstract val output: RegularFileProperty

    @TaskAction
    fun prepare() {
        @Suppress("UNCHECKED_CAST")
        val spec = JsonSlurper().parse(source.get().asFile) as MutableMap<String, Any?>
        val prepared = OpenApiPrep(spec, tags.get().toSet()).run()
        output.get().asFile.writeText(JsonOutput.prettyPrint(JsonOutput.toJson(prepared)) + "\n")
    }
}

@Suppress("UNCHECKED_CAST")
internal class OpenApiPrep(private val spec: MutableMap<String, Any?>, private val tags: Set<String>) {
    private val schemas: Map<String, Any?> =
        ((spec["components"] as? Map<String, Any?>)?.get("schemas") as? Map<String, Any?>).orEmpty()

    fun run(): Map<String, Any?> {
        val paths = spec["paths"] as Map<String, Any?>
        val keptPaths = linkedMapOf<String, Any?>()
        for ((path, item) in paths) {
            val ops = (item as Map<String, Any?>).filter { (method, op) ->
                method !in METHODS || (op as? Map<String, Any?>)?.let(::tagged) == true
            }
            if (ops.keys.any { it in METHODS }) keptPaths[path] = ops.mapValues { (method, op) -> if (method in METHODS) withListParams(op as Map<String, Any?>) else op }
        }
        spec["paths"] = keptPaths
        keptPaths.values.forEach { item ->
            ((item as Map<String, Any?>)["patch"] as? Map<String, Any?>)?.let(::markPatchBody)
            (item["put"] as? Map<String, Any?>)?.takeIf { it["operationId"] in PARTIAL_PUTS }?.let(::markPatchBody)
        }
        ADDED_LATER.forEach { (name, properties) ->
            (schemas[name] as? MutableMap<String, Any?>)?.let { schema ->
                schema["required"] = (schema["required"] as? List<String>).orEmpty() - properties
            }
        }
        val reached = linkedSetOf<String>()
        collectRefs(keptPaths, reached)
        (spec["components"] as MutableMap<String, Any?>)["schemas"] = schemas.filterKeys { it in reached }.toSortedMap()
        return spec
    }

    private fun tagged(op: Map<String, Any?>): Boolean = (op["tags"] as? List<String>).orEmpty().any { it in tags }

    private fun withListParams(op: Map<String, Any?>): Map<String, Any?> {
        val params = op["parameters"] as? List<Map<String, Any?>> ?: return op
        return op + ("parameters" to params.map { param ->
            val schema = param["schema"] as? Map<String, Any?>
            val list = (schema?.get("anyOf") as? List<Map<String, Any?>>)?.let(::oneOrList)
            if (param["in"] == "query" && list != null) param + ("schema" to list) else param
        })
    }

    private fun markPatchBody(op: Map<String, Any?>) {
        val content = (op["requestBody"] as? Map<String, Any?>)?.get("content") as? Map<String, Any?>
        var body = (content?.get("application/json") as? Map<String, Any?>)?.get("schema") as? Map<String, Any?>
        while (body != null && body["\$ref"] is String) body = schemas[(body["\$ref"] as String).removePrefix(REF)] as? Map<String, Any?>
        val properties = body?.get("properties") as? Map<String, Any?> ?: return
        val required = (body["required"] as? List<String>).orEmpty()
        for ((name, property) in properties) {
            if (name !in required && property is MutableMap<*, *> && nullable(property as Map<String, Any?>)) {
                (property as MutableMap<String, Any?>)[PATCH_MARK] = true
            }
        }
    }

    /** `type: [X, "null"]`, `nullable: true` or a union with a `null` branch. */
    private fun nullable(schema: Map<String, Any?>): Boolean =
        schema["type"] == "null" || (schema["type"] as? List<*>)?.contains("null") == true || schema["nullable"] == true ||
            listOf("anyOf", "oneOf").any { key -> (schema[key] as? List<Map<String, Any?>>).orEmpty().any(::nullable) }

    /** The array branch of `anyOf [X, array of X]`, or null for any other union. */
    private fun oneOrList(branches: List<Map<String, Any?>>): Map<String, Any?>? {
        if (branches.size != 2) return null
        val list = branches.firstOrNull { it["type"] == "array" } ?: return null
        val one = branches.first { it !== list }
        return list.takeIf { it["items"] == one }
    }

    private fun collectRefs(node: Any?, into: MutableSet<String>) {
        when (node) {
            is Map<*, *> -> {
                (node["\$ref"] as? String)?.removePrefix(REF)?.let { name ->
                    if (into.add(name)) collectRefs(schemas[name], into)
                }
                node.values.forEach { collectRefs(it, into) }
            }
            is List<*> -> node.forEach { collectRefs(it, into) }
        }
    }

    private companion object {
        const val REF = "#/components/schemas/"
        const val PATCH_MARK = "x-plimail-patch"

        /** PUT operations that update only what the body holds, by `operationId`. Add one here, not every PUT. */
        val PARTIAL_PUTS = setOf("tasks_updateTask")

        /** Properties of answers that servers before them leave out, by schema. */
        val ADDED_LATER = mapOf("AutodiscoverResult" to setOf("signIn", "microsoftAccount"))
        val METHODS = setOf("get", "post", "put", "patch", "delete")
    }
}
