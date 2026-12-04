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
        val METHODS = setOf("get", "post", "put", "patch", "delete")
    }
}
