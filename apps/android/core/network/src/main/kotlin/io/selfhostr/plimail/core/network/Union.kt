package io.selfhostr.plimail.core.network

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * What an object of one branch of a union of the contract looks like, written by `PrepareOpenApiSpec` from the spec.
 * [literals]: the fields that always hold one value there (`ok: false`, `type: "one-click"`); [required]: the fields
 * the contract always sends; [known]: every field it names, [required] and [literals] included.
 */
class UnionShape(val literals: Map<String, String>, val required: Set<String>, val known: Set<String>)

/**
 * The branch of the union [name] that [element] is. The models are read leniently (unknown fields ignored, a missing
 * nullable one null), so many a branch takes an answer meant for another: `{ ok: true, connection: "failed" }` reads as
 * `{ ok }`. So, for an object:
 *
 * - a branch whose literal field holds another value here is never it: better no answer than the opposite one;
 * - of the others, first the one that knows the most of the fields sent, then the one that misses the fewest of its own,
 *   then the order of the contract. A server older than the contract, which leaves fields out, is thereby still read.
 *
 * [shapes] has one entry per branch, itself a list as a branch may be a union; empty for a branch that is no object.
 * [decoders], in the same order, give null for another kind of JSON.
 */
fun <T : Any> decodeUnion(name: String, element: JsonElement, shapes: List<List<UnionShape>>, decoders: List<() -> T?>): T {
    var cause: Exception? = null
    for (i in branchOrder(element, shapes, decoders.size)) {
        try {
            decoders[i]()?.let { return it }
        } catch (e: Exception) {
            cause = cause ?: e
        }
    }
    // Not the messages of the failures: they quote the answer, which may hold a token.
    throw SerializationException("No branch of $name reads this answer (${cause?.javaClass?.simpleName ?: "none fits"})")
}

private class Fit(val index: Int, val sent: Int, val missing: Int)

private fun branchOrder(element: JsonElement, shapes: List<List<UnionShape>>, count: Int): List<Int> {
    if (element !is JsonObject || shapes.size != count) return List(count) { it }
    return (0 until count).mapNotNull { i ->
        if (shapes[i].isEmpty()) return@mapNotNull Fit(i, 0, 0)
        shapes[i].filterNot { it.contradicts(element) }
            .map { shape -> Fit(i, element.keys.count { it in shape.known }, shape.required.count { it !in element }) }
            .minWithOrNull(BEST)
    }.sortedWith(BEST).map { it.index }
}

private val BEST = compareByDescending<Fit> { it.sent }.thenBy { it.missing }.thenBy { it.index }

private fun UnionShape.contradicts(sent: JsonObject): Boolean = literals.any { (field, value) ->
    val said = sent[field]
    said != null && said !is JsonNull && (said as? JsonPrimitive)?.content != value
}
