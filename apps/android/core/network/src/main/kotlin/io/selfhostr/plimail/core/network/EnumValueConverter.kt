package io.selfhostr.plimail.core.network

import retrofit2.Converter
import retrofit2.Retrofit
import java.lang.reflect.Type

/**
 * Query and path values of a generated enum (`PropertySizeMailGetAttachmentThumbnail._128`): Retrofit writes
 * `toString()`, the constant's name (`_128`), where the API wants its wire value (`128`). The generator gives
 * every enum a `value` property with that wire value; this sends it.
 */
object EnumValueConverterFactory : Converter.Factory() {
    override fun stringConverter(type: Type, annotations: Array<out Annotation>, retrofit: Retrofit): Converter<*, String>? {
        val cls = type as? Class<*> ?: return null
        if (!cls.isEnum) return null
        val getter = runCatching { cls.getMethod("getValue") }.getOrNull()?.takeIf { it.returnType == String::class.java } ?: return null
        return Converter<Any, String> { value -> getter.invoke(value) as String }
    }
}
