package io.selfhostr.plimail.core.network

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.SerialKind
import kotlinx.serialization.descriptors.StructureKind
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.serializer
import kotlinx.serialization.serializerOrNull
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.descriptors.capturedKClass
import kotlinx.serialization.modules.SerializersModule

/*
 * A later server may send a value an enumeration of the contract does not have yet (a new status, a new kind). The
 * generated enums have no « unknown » entry and a required property has no default, so [PlimailHttp.json] alone fails
 * the WHOLE answer on it, and a failed 2xx counts as « no server » (see meansNoServer): a list of ten items with one
 * new status would show nothing. This is the one place that reads answers leniently, used by the Retrofit converter
 * and by the union decoders:
 *
 * - inside a list, a nullable or optional property becomes null, or its default;
 * - outside of one it stays as it is, and is read or refused as before: a screen may take « not there » for an older
 *   server, and must not be told so of a word it cannot read (`signIn` of accounts.autodiscover);
 * - an object whose REQUIRED, non-null enumeration holds an unknown value is a thing the app does not understand:
 *   inside a list (or the values of a map) it is left out, the others are read; nothing is ever read as another
 *   value, so no « fine », « allowed » or « verified » appears from a word the app cannot read;
 * - with no list around it (the answer itself is such an object) nothing can be left out: it fails as before.
 *
 * The fast path is untouched: only an answer that failed is read a second time.
 */

/** [element] with the objects the app cannot read left out of its lists, or null when [element] itself is one. */
@OptIn(ExperimentalSerializationApi::class, kotlinx.serialization.InternalSerializationApi::class)
internal fun scrub(element: JsonElement, descriptor: SerialDescriptor, module: SerializersModule, inList: Boolean = false): JsonElement? = when (descriptor.kind) {
    // The generator marks some enumerations @Contextual: read the descriptor of what the runtime really uses.
    SerialKind.CONTEXTUAL -> {
        val type = descriptor.capturedKClass
        val real = type?.let { module.getContextual(it)?.descriptor ?: it.serializerOrNull()?.descriptor }
        if (real == null || real.kind == SerialKind.CONTEXTUAL) element else scrub(element, real, module, inList)
    }
    SerialKind.ENUM -> {
        val word = (element as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (word != null && (0 until descriptor.elementsCount).none { descriptor.getElementName(it) == word }) null else element
    }
    StructureKind.CLASS -> if (element is JsonObject) scrubObject(element, descriptor, module, inList) else element
    StructureKind.LIST -> if (element is JsonArray) {
        val inner = descriptor.getElementDescriptor(0)
        JsonArray(element.mapNotNull { scrub(it, inner, module, inList = true) })
    } else {
        element
    }
    StructureKind.MAP -> if (element is JsonObject) {
        val inner = descriptor.getElementDescriptor(1)
        JsonObject(element.mapNotNull { (key, value) -> scrub(value, inner, module, inList = true)?.let { key to it } }.toMap())
    } else {
        element
    }
    // A primitive, a contextual value, a union (its own decoder calls this for the branch it reads).
    else -> element
}

private fun scrubObject(obj: JsonObject, descriptor: SerialDescriptor, module: SerializersModule, inList: Boolean): JsonElement? {
    var changed: MutableMap<String, JsonElement>? = null
    fun edit() = changed ?: obj.toMutableMap().also { changed = it }
    for (i in 0 until descriptor.elementsCount) {
        val name = descriptor.getElementName(i)
        val value = obj[name] ?: continue
        val inner = descriptor.getElementDescriptor(i)
        val kept = scrub(value, inner, module, inList)
        when {
            kept == null && !inList && (inner.isNullable || descriptor.isElementOptional(i)) -> Unit
            // A property that may be null or absent is: nothing is better than a word the app cannot read.
            kept == null && inner.isNullable -> edit()[name] = JsonNull
            kept == null && descriptor.isElementOptional(i) -> edit().remove(name)
            // Required: the object is a thing the app does not understand.
            kept == null -> return null
            kept !== value -> edit()[name] = kept
        }
    }
    return changed?.let { JsonObject(it) } ?: obj
}

/** [text] read as [serializer], leniently as above. Throws what [Json.decodeFromString] throws when nothing can be kept. */
fun <T> Json.decodeLenient(serializer: KSerializer<T>, text: String): T = try {
    decodeFromString(serializer, text)
} catch (e: SerializationException) {
    val fixed = scrub(parseToJsonElement(text), serializer.descriptor, serializersModule) ?: throw e
    decodeFromJsonElement(serializer, fixed)
}

/** [element] read as [serializer], leniently as above (the branch decoders of a union). */
fun <T> Json.decodeLenient(serializer: KSerializer<T>, element: JsonElement): T = try {
    decodeFromJsonElement(serializer, element)
} catch (e: SerializationException) {
    val fixed = scrub(element, serializer.descriptor, serializersModule) ?: throw e
    if (fixed == element) throw e
    decodeFromJsonElement(serializer, fixed)
}

inline fun <reified T> Json.decodeLenient(element: JsonElement): T = decodeLenient(serializersModule.serializer<T>(), element)

inline fun <reified T> Json.decodeLenient(text: String): T = decodeLenient(serializersModule.serializer<T>(), text)
