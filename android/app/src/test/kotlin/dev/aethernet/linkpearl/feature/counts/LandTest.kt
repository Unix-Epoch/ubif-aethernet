package dev.aethernet.linkpearl.feature.counts

import org.junit.Assert.assertEquals
import org.junit.Test

/** Lay of the Land's lists on the phone: categories, search, the four sorts and their sections, as the browser's panel has them. Fake data. */
class LandTest {
    private fun item(id: String, name: String, group: String, device: String, counted: String) =
        CtItem(id, name, group, counted.indices.map { "$id-S$it" }, counted.map { it == '1' }, device)

    private val land = CtLand(
        "r", 1, "UBF-000001", "900", expected = 10, scanned = 4, missing = 6, unexpected = 2,
        items = listOf(
            item("1", "iPhone 13 Pro Glass/LCD, Test", "Mobility", "iPhone 13 Pro", "100"),
            item("2", "iPhone 9 Battery, Test", "Mobility", "iPhone 9", "10"),
            item("3", "Test Cable", "Accessories", "", "0"),
            item("4", "iPhone 13 Pro Battery, Test", "Mobility", "iPhone 13 Pro", "011"),
            item("5", "Galaxy S24 Back Glass, Test", "", "Galaxy S24", "11"), // nothing missing
        ),
        odd = listOf(CtOdd("ZZ1", "duplicate"), CtOdd("ZZ2", "unknownitem")),
    )
    private fun titles(rows: List<CtRow>) = rows.map { if (it is CtRow.Section) "# ${it.title} ${it.missing}" else (it as CtRow.Entry).title }

    @Test fun categories_count_missing_serials_most_first() {
        assertEquals(listOf("Mobility" to 4, "Accessories" to 1), Land.categories(land))
    }

    @Test fun most_missing_first_and_a_category() {
        assertEquals(listOf("iPhone 13 Pro Glass/LCD, Test", "Test Cable", "iPhone 13 Pro Battery, Test", "iPhone 9 Battery, Test"), titles(Land.missing(land, null, "", CtSort.Missing)))
        assertEquals(listOf("Test Cable"), titles(Land.missing(land, "Accessories", "", CtSort.Missing)))
    }

    @Test fun by_device_in_natural_order_with_sections_and_no_device_last() {
        assertEquals(
            listOf("# iPhone 9 1", "iPhone 9 Battery, Test", "# iPhone 13 Pro 3", "iPhone 13 Pro Glass/LCD, Test", "iPhone 13 Pro Battery, Test", "# Other 1", "Test Cable"),
            titles(Land.missing(land, null, "", CtSort.Device)),
        )
    }

    @Test fun by_category_with_sections() {
        assertEquals(
            listOf("# Accessories 1", "Test Cable", "# Mobility 4", "iPhone 13 Pro Glass/LCD, Test", "iPhone 13 Pro Battery, Test", "iPhone 9 Battery, Test"),
            titles(Land.missing(land, null, "", CtSort.Category)),
        )
    }

    @Test fun search_matches_an_item_by_device_or_only_its_matching_serials() {
        assertEquals(listOf("iPhone 9 Battery, Test"), titles(Land.missing(land, null, "iphone 9", CtSort.Name)))
        val rows = Land.missing(land, null, "1-S2", CtSort.Name).filterIsInstance<CtRow.Entry>()
        assertEquals(listOf("1-S2"), rows.single().shown)
    }

    @Test fun unexpected_in_the_browsers_bucket_order() {
        assertEquals(listOf("Not in stock for this store", "Scanned twice"), Land.unexpected(land, "").map { it.title })
        assertEquals(listOf("Scanned twice"), Land.unexpected(land, "zz1").map { it.title })
    }

    @Test fun natural_order() {
        assertEquals(listOf("iPad 9", "iPhone 9", "iPhone 11", "iPhone 11 Pro"), listOf("iPhone 11 Pro", "iPhone 11", "iPhone 9", "iPad 9").sortedWith(Land.natural))
    }
}
