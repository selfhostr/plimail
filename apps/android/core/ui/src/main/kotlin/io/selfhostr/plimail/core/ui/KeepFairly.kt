package io.selfhostr.plimail.core.ui

/**
 * [max] items at most, in the order they had: the first of every [series], then the second of every one, and so on, so
 * one that repeats every minute never pushes the others out. [fits] is asked for each item in that turn; false leaves it out.
 */
fun <T> List<T>.keepFairly(max: Int, series: (T) -> Any, fits: (T) -> Boolean = { true }): List<T> {
    val seen = HashMap<Any, Int>()
    val turns = map { item -> series(item).let { key -> (seen[key] ?: 0).also { seen[key] = it + 1 } } }
    val kept = ArrayList<Int>(minOf(size, max))
    for (i in indices.sortedBy { turns[it] }) {
        if (kept.size >= max) break
        if (fits(this[i])) kept += i
    }
    return if (kept.size == size) this else kept.sorted().map { this[it] }
}
