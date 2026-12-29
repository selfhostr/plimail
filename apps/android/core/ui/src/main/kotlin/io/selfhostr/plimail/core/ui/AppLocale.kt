package io.selfhostr.plimail.core.ui

import java.text.DecimalFormatSymbols
import java.time.format.DateTimeFormatter
import java.util.Locale

private val SPOKEN = setOf("fr", "en", "de", "it")

/**
 * The locale of the app's texts: the phone's, or the app's own language (Android 13), with its region. A phone that
 * speaks none of the four reads English (`values`), so its dates and numbers are English too, in its own region.
 */
fun appLocale(locale: Locale = Locale.getDefault()): Locale =
    if (locale.language in SPOKEN) locale else Locale.Builder().setLanguage("en").setRegion(locale.country).build()

/** The language the server is told: "fr", "en", "de" or "it". */
fun appLanguage(): String = appLocale().language

/** A date pattern written in the French order ("EEEE d MMMM yyyy"), in the order and with the marks of [locale]. */
fun datePattern(french: String, locale: Locale = appLocale()): String = when {
    locale.language == "de" -> french.replace(Regex("\\bd (?=MMM)"), "d. ").replace(Regex("\\b(EEEE?) (?=d\\. )"), "$1, ")
    locale.language == "en" && locale.country == "US" -> french
        .replace(Regex("\\bd (MMMM?) yyyy"), "$1 d, yyyy")
        .replace(Regex("\\bd (MMMM?)"), "$1 d")
        .replace(Regex("\\b(EEEE?) (?=MMM)"), "$1, ")
    else -> french
}

fun dateFormat(french: String, locale: Locale = appLocale()): DateTimeFormatter =
    DateTimeFormatter.ofPattern(datePattern(french, locale), locale)

fun String.capitalizedFor(locale: Locale = appLocale()): String = replaceFirstChar { it.titlecase(locale) }

/** `%.1f` with the decimal mark of the app's language. */
fun oneDecimal(value: Double): String = String.format(appLocale(), "%.1f", value)

fun decimalMark(): Char = DecimalFormatSymbols.getInstance(appLocale()).decimalSeparator

/** The units of a file size: `o`, `Ko`, `Mo` in French, `B`, `KB`, `MB` elsewhere. */
data class ByteUnits(val bytes: String, val kilo: String, val mega: String)

fun byteUnits(locale: Locale = appLocale()): ByteUnits =
    if (locale.language == "fr") ByteUnits("o", "Ko", "Mo") else ByteUnits("B", "KB", "MB")
