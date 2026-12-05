package dev.aethernet.linkpearl.feature.counts

import dev.aethernet.linkpearl.core.design.Fmt

/** How Lay of the Land's Missing list is ordered, as in the browser's panel (src/60-count-check.js). */
enum class CtSort(val label: String) {
    Missing("Most missing first"), Name("Item name A–Z"), Category("By category"), Device("By device"),
}

/** A row of Lay of the Land: a section heading (a category or a device, with how many it is missing), or an entry with the serials shown. */
sealed interface CtRow {
    val key: String
    data class Section(val title: String, val missing: Int) : CtRow { override val key get() = "h:$title" }
    /** An item with missing serials ([item] set), or one of Portal's buckets of unexpected scans ([bucket] set). [total]: the entry's count line. */
    data class Entry(override val key: String, val title: String, val group: String?, val total: String, val shown: List<String>, val item: CtItem? = null, val bucket: String? = null) : CtRow
}

/** Lay of the Land's lists, filtered and sorted the way the browser's panel does it. */
object Land {
    const val OTHER = "Other"
    /** Portal's buckets, in the browser's order. */
    val BUCKETS = listOf("unknownitem", "invalidformat", "duplicate")

    fun groupOf(i: CtItem) = i.group.ifBlank { OTHER }

    /** Categories (Portal's item groups) with how many serials each is missing, most first. */
    fun categories(land: CtLand): List<Pair<String, Int>> =
        land.items.filter { it.missing.isNotEmpty() }.groupBy(::groupOf).map { (g, l) -> g to l.sumOf { it.missing.size } }.sortedByDescending { it.second }

    /** Natural order: "iPhone 9" before "iPhone 11"; case ignored. */
    val natural = Comparator<String> { a, b ->
        val re = Regex("\\d+|\\D+")
        val x = re.findAll(a.lowercase()).map { it.value }.toList()
        val y = re.findAll(b.lowercase()).map { it.value }.toList()
        for (k in 0 until minOf(x.size, y.size)) {
            val p = x[k]; val q = y[k]
            val c = if (p[0].isDigit() && q[0].isDigit()) p.trimStart('0').padStart(20, '0').compareTo(q.trimStart('0').padStart(20, '0')) else p.compareTo(q)
            if (c != 0) return@Comparator c
        }
        x.size.compareTo(y.size)
    }

    private fun hit(q: String, vararg xs: String?) = q.isEmpty() || xs.any { it != null && it.contains(q, ignoreCase = true) }

    /**
     * The Missing list: items in [category] (null = all) that match [query] (an item matching by name, number, category or device shows
     * all its missing serials; otherwise only the serials that match), in [sort] order, with section headings when sorted by category or device.
     */
    fun missing(land: CtLand, category: String?, query: String, sort: CtSort): List<CtRow> {
        val q = query.trim()
        val byCat = categories(land).toMap()
        val items = land.items.asSequence()
            .filter { it.missing.isNotEmpty() && (category == null || groupOf(it) == category) }
            .map { it to if (hit(q, it.name, it.itemId, it.group, it.device)) it.missing else it.missing.filter { s -> hit(q, s) } }
            .filter { it.second.isNotEmpty() }
            .toList()
        val most = compareByDescending<Pair<CtItem, List<String>>> { it.first.missing.size }.thenBy { it.first.name }
        val sorted = items.sortedWith(when (sort) {
            CtSort.Missing -> most
            CtSort.Name -> compareBy { it.first.name }
            CtSort.Category -> compareBy<Pair<CtItem, List<String>>> { it.first.group }.then(most)
            // Items whose name names no device go last.
            CtSort.Device -> compareBy<Pair<CtItem, List<String>>> { it.first.device.isBlank() }.thenComparator { a, b -> natural.compare(a.first.device, b.first.device) }.then(most)
        })
        val byDev = sorted.groupBy { it.first.device }.mapValues { (_, l) -> l.sumOf { it.first.missing.size } }
        val rows = mutableListOf<CtRow>()
        var last: String? = null
        for ((item, shown) in sorted) {
            val head = when (sort) { CtSort.Category -> groupOf(item); CtSort.Device -> item.device; else -> null }
            if (head != null && head != last) {
                last = head
                rows += CtRow.Section(head.ifBlank { OTHER }, if (sort == CtSort.Category) byCat[head] ?: 0 else byDev[head] ?: 0)
            }
            rows += CtRow.Entry("item:${item.itemId}", item.name.ifBlank { item.itemId }, item.group, "${Fmt.count(item.missing.size)} of ${Fmt.count(item.serials.size)}", shown, item = item)
        }
        return rows
    }

    /** The Unexpected list: Portal's buckets with the scans that match [query]. */
    fun unexpected(land: CtLand, query: String): List<CtRow.Entry> {
        val q = query.trim()
        return BUCKETS.mapNotNull { b ->
            val l = land.odd.filter { it.bucket == b && hit(q, it.serial, Counts.bucketName(b)) }
            if (l.isEmpty()) null else CtRow.Entry("bucket:$b", Counts.bucketName(b), null, Fmt.count(l.size), l.map { it.serial }, bucket = b)
        }
    }
}
