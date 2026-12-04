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
 * Turns the OpenAPI file written from `packages/contract` into what openapi-generator's Kotlin client can
 * compile and decode. Every step is a workaround for a generator limit, listed in the review of #424; drop a
 * step once the spec no longer needs it. The meaning of the API is never changed:
 *
 * 1. Keeps only the operations whose tag is in [tags] (the screens built so far), then only the schemas they
 *    reach, so the WebSocket (`Ws*`) and DAV (`Dav*`) models, which no route uses, never reach the generator.
 * 2. Drops an operation whose path has a `{param}` it does not declare (the generator refuses the spec).
 * 3. `const` on a boolean, number or string becomes the plain type (the generator writes a boolean `const`
 *    as an enum of strings, which does not compile).
 * 4. An `anyOf` or `oneOf` whose branches are all objects becomes one object with the union of their
 *    properties, all optional, with or without a `discriminator` (the generator writes a discriminated union as a
 *    non-sealed `@Serializable` interface, which does not compile). The generator otherwise merges them with every field required,
 *    and no real answer decodes (`auth.login`, `auth.deviceLogin`). A screen tells the cases apart by the
 *    field that is set (`requiresTOTP`, `token`...). Any other union becomes a free-form value (JsonElement).
 * 5. `{ "not": {} }` (a `z.never()` property) is removed.
 * 6. A nullable property (`type: [X, "null"]` or `anyOf: [X, null]`) becomes an optional one of type X: the
 *    generator cannot write a nullable inline object (`AnyOf<>`), and an optional Kotlin property decodes an
 *    explicit `null` the same way.
 * 7. A type array of several scalar types (`["number", "string"]`, a draft uid, a preference) becomes a
 *    free-form value (JsonElement): the generator writes an empty class that neither decodes nor encodes it.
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
    private val schemas: MutableMap<String, Any?> =
        ((spec["components"] as? MutableMap<String, Any?>)?.get("schemas") as? MutableMap<String, Any?>) ?: mutableMapOf()

    fun run(): Map<String, Any?> {
        val paths = spec["paths"] as MutableMap<String, Any?>
        val keptPaths = linkedMapOf<String, Any?>()
        for ((path, item) in paths) {
            val ops = (item as Map<String, Any?>).filter { (method, op) ->
                method in METHODS && op is Map<*, *> && keep(path, op as Map<String, Any?>)
            }
            if (ops.isNotEmpty()) keptPaths[path] = LinkedHashMap(ops)
        }
        spec["paths"] = keptPaths
        // Fix every schema first (unions are merged from the original branches), then prune.
        val fixed = schemas.mapValues { (_, s) -> fix(s) }
        schemas.clear()
        schemas.putAll(fixed)
        spec["paths"] = fix(keptPaths)
        val reached = linkedSetOf<String>()
        collectRefs(spec["paths"], reached)
        val kept = schemas.filterKeys { it in reached }.toSortedMap()
        (spec["components"] as MutableMap<String, Any?>)["schemas"] = kept
        return spec
    }

    private fun keep(path: String, op: Map<String, Any?>): Boolean {
        val opTags = (op["tags"] as? List<String>).orEmpty()
        if (opTags.none { it in tags }) return false
        val declared = (op["parameters"] as? List<Map<String, Any?>>).orEmpty()
            .filter { it["in"] == "path" }.map { it["name"] }.toSet()
        val used = Regex("""\{([^}]+)}""").findAll(path).map { it.groupValues[1] }.toSet()
        return declared.containsAll(used)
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

    private fun resolve(schema: Any?, depth: Int = 0): Map<String, Any?>? {
        val map = schema as? Map<String, Any?> ?: return null
        val ref = map["\$ref"] as? String ?: return map
        if (depth > 20) return null
        return resolve(schemas[ref.removePrefix(REF)], depth + 1)
    }

    private fun fix(node: Any?): Any? = when (node) {
        is Map<*, *> -> fixMap(node as Map<String, Any?>)
        is List<*> -> node.map { fix(it) }
        else -> node
    }

    private fun fixMap(map: Map<String, Any?>): Map<String, Any?> {
        val union = (map["anyOf"] ?: map["oneOf"]) as? List<Any?>
        if (union != null) {
            val nonNull = union.filterNot { (it as? Map<*, *>)?.get("type") == "null" }
            val nullable = nonNull.size != union.size
            val merged = if (nonNull.size == 1) fix(nonNull[0]) as Map<String, Any?> else mergeObjects(nonNull)
            return if (nullable) nullableOf(merged) else merged
        }
        val out = linkedMapOf<String, Any?>()
        for ((key, value) in map) {
            when {
                key == "const" -> Unit
                key == "properties" && value is Map<*, *> ->
                    out[key] = (value as Map<String, Any?>).filterValues { !isNever(it) }
                        .mapValues { withoutNull(fix(it.value)) }
                key == "required" && value is List<*> -> {
                    val props = map["properties"] as? Map<String, Any?>
                    out[key] = value.filter { name ->
                        val prop = props?.get(name as String) ?: return@filter true
                        !isNever(prop) && !isNullable(fix(prop))
                    }
                }
                else -> out[key] = fix(value)
            }
        }
        if ("const" in map && "type" !in out) out["type"] = constType(map["const"])
        val type = out["type"]
        if (type is List<*> && type.count { it != "null" } > 1) {
            out.remove("type")
            if ("null" in type) out[NULLABLE] = true
        }
        return out
    }

    /** `{ X, nullable }` in the 3.1 form the generator reads: a type array, or `anyOf [X, null]` for a `$ref`. */
    private fun nullableOf(schema: Map<String, Any?>): Map<String, Any?> {
        val type = schema["type"]
        return when {
            type is String -> schema + ("type" to listOf(type, "null"))
            type is List<*> -> if ("null" in type) schema else schema + ("type" to type + "null")
            else -> mapOf("anyOf" to listOf(schema, mapOf("type" to "null")))
        }
    }

    private fun isNullable(schema: Any?): Boolean {
        val map = schema as? Map<*, *> ?: return false
        if (map[NULLABLE] == true) return true
        val type = map["type"]
        if (type is List<*> && "null" in type) return true
        val anyOf = map["anyOf"] as? List<*> ?: return false
        return anyOf.any { (it as? Map<*, *>)?.get("type") == "null" }
    }

    /** The schema of a nullable property without its `null`: the property is made optional instead. */
    private fun withoutNull(schema: Any?): Any? {
        val map = schema as? Map<String, Any?> ?: return schema
        if (!isNullable(map)) return map
        if (map[NULLABLE] == true) return map - NULLABLE
        val type = map["type"]
        if (type is List<*>) {
            val rest = type.filter { it != "null" }
            return map + ("type" to (if (rest.size == 1) rest[0] else rest))
        }
        val branches = (map["anyOf"] as List<*>).filterNot { (it as? Map<*, *>)?.get("type") == "null" }
        return if (branches.size == 1) branches[0] else map - "anyOf" + ("anyOf" to branches)
    }

    private fun mergeObjects(branches: List<Any?>): Map<String, Any?> {
        val resolved = branches.map { b -> resolve(b)?.let { fix(it) as Map<String, Any?> } }
        if (resolved.any { it == null || !isObject(it) }) return mapOf() // free-form: JsonElement
        val props = linkedMapOf<String, Any?>()
        val conflicting = mutableSetOf<String>()
        for (branch in resolved) {
            val branchProps = (branch!!["properties"] as? Map<String, Any?>).orEmpty()
            for ((name, schema) in branchProps) {
                val previous = props[name]
                if (previous == null) props[name] = schema
                else if (previous != schema && !sameType(previous, schema)) conflicting += name
            }
        }
        conflicting.forEach { props[it] = mapOf<String, Any?>() }
        val description = resolved.mapNotNull { it!!["description"] as? String }.firstOrNull()
        return buildMap {
            put("type", "object")
            if (description != null) put("description", description)
            put("properties", props)
        }
    }

    private fun isObject(schema: Map<String, Any?>): Boolean =
        schema["type"] == "object" || (schema["type"] == null && schema["properties"] is Map<*, *>)

    private fun sameType(a: Any?, b: Any?): Boolean {
        val ta = (a as? Map<*, *>)?.let { it["type"] ?: it["\$ref"] }
        val tb = (b as? Map<*, *>)?.let { it["type"] ?: it["\$ref"] }
        return ta != null && ta == tb && (a as Map<*, *>)["type"] != "object" && (a["type"] != "array")
    }

    private fun isNever(schema: Any?): Boolean {
        val map = schema as? Map<*, *> ?: return false
        return map.size == 1 && (map["not"] as? Map<*, *>)?.isEmpty() == true
    }

    private fun constType(value: Any?): String = when (value) {
        is Boolean -> "boolean"
        is Int, is Long -> "integer"
        is Number -> "number"
        else -> "string"
    }

    private companion object {
        const val REF = "#/components/schemas/"

        /** Marks a free-form value (step 7) that was nullable, so the property is made optional. */
        const val NULLABLE = "x-plimail-nullable"
        val METHODS = setOf("get", "post", "put", "patch", "delete")
    }
}
