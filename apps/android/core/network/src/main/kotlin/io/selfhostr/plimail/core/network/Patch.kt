package io.selfhostr.plimail.core.network

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/**
 * A field of a PATCH body that the server can be told to leave, to clear or to set: absent from the JSON, an
 * explicit `null`, or a value. The generated models use it for every optional nullable property of a PATCH
 * request body (`PrepareOpenApiSpec` marks them, `openapi-templates/data_class_opt_var.mustache` types them),
 * since `T? = null` with [PlimailHttp.json] (`explicitNulls = false`) cannot send the `null` that clears.
 *
 * The default is [Absent], left out of the JSON (`encodeDefaults` is off), so a body built with only the fields
 * that change sends only those. Every other property and request is encoded as before.
 */
@Serializable(with = PatchSerializer::class)
sealed interface Patch<out T> {
    /** Not sent: the server keeps the stored value. */
    data object Absent : Patch<Nothing>

    /** Sent as `null`: the server clears the field. */
    data object Null : Patch<Nothing>

    /** Sent as this value. */
    data class Value<out T>(val value: T) : Patch<T>

    /** The value, or null for [Absent] and [Null]. */
    val valueOrNull: T? get() = (this as? Value<T>)?.value

    companion object {
        /** A value, or [Null] (clear) when it is null. */
        fun <T> of(value: T?): Patch<T> = if (value == null) Null else Value(value)

        /** A value, or [Absent] (unchanged) when it is null: what `T? = null` meant before. */
        fun <T> ofNotNull(value: T?): Patch<T> = if (value == null) Absent else Value(value)
    }
}

/**
 * Writes [Patch.Null] as `null` and [Patch.Value] with the value's serializer; [Patch.Absent] never reaches it
 * as a property (it is the default, left out). Reads `null` as [Patch.Null]; a missing key is the default.
 */
class PatchSerializer<T>(private val value: KSerializer<T>) : KSerializer<Patch<T>> {
    @Suppress("UNCHECKED_CAST")
    private val nullable = (value as KSerializer<Any>).nullable as KSerializer<T?>

    // Nullable, so that `coerceInputValues` hands a JSON null to [deserialize] instead of the default.
    override val descriptor: SerialDescriptor = nullable.descriptor

    @OptIn(ExperimentalSerializationApi::class)
    override fun serialize(encoder: Encoder, value: Patch<T>) {
        when (value) {
            is Patch.Value -> encoder.encodeSerializableValue(this.value, value.value)
            Patch.Null, Patch.Absent -> encoder.encodeNull()
        }
    }

    override fun deserialize(decoder: Decoder): Patch<T> = Patch.of(decoder.decodeSerializableValue(nullable))
}
