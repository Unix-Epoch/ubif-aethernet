package dev.aethernet.linkpearl.feature.counts.screenshot

import androidx.compose.ui.test.junit4.createComposeRule
import dev.aethernet.linkpearl.core.nav.LpNavScaffold
import dev.aethernet.linkpearl.core.nav.TopLevel
import dev.aethernet.linkpearl.feature.counts.CountScreen
import dev.aethernet.linkpearl.feature.counts.CtItem
import dev.aethernet.linkpearl.feature.counts.CtLand
import dev.aethernet.linkpearl.feature.counts.CtOdd
import dev.aethernet.linkpearl.feature.counts.CtUi
import dev.aethernet.linkpearl.testing.Device
import dev.aethernet.linkpearl.testing.shoot
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.ParameterizedRobolectricTestRunner.Parameters

/** Count's Lay of the Land at phone size, dark and light (a detail screen: no bottom bar). Fake data. Output `counts/<device>-land-<dark|light>.png`. */
@RunWith(ParameterizedRobolectricTestRunner::class)
class CountsScreenshotTest(private val device: Device, private val dark: Boolean) {
    @get:Rule val rule = createComposeRule()

    companion object {
        @JvmStatic
        @Parameters(name = "{0} dark={1}")
        fun params(): List<Array<Any>> = buildList { for (dark in listOf(true, false)) add(arrayOf(Device.Phone, dark)) }

        private fun item(id: String, name: String, group: String, device: String, counted: String) =
            CtItem(id, name, group, counted.indices.map { "$id-00000${1000 + it}" }, counted.map { it == '1' }, device)

        val land = CtLand(
            "r", 3, "UBF-000001", "999", expected = 32, scanned = 21, missing = 11, unexpected = 2,
            items = listOf(
                item("176255", "iPhone 15 Display Assembly", "Mobility", "iPhone 15", "1100"),
                item("180001", "Galaxy S24 Battery", "Mobility", "Galaxy S24", "100"),
                item("176300", "iPhone 13 Pro Glass/LCD, Test", "Mobility", "iPhone 13 Pro", "0001"),
                item("310001", "Test USB C Cable 6ft", "Accessories", "", "10"),
                item("410001", "Test Screen Protector", "Reportable Consumables", "", "1111"),
            ),
            odd = listOf(CtOdd("999999-0000000001", "unknownitem"), CtOdd("176255-0000001000", "duplicate")),
        )
    }

    @Test fun render() = rule.shoot("counts", "land", device, dark) {
        LpNavScaffold(selected = TopLevel.Retrace, onSelect = {}, showBar = false) {
            CountScreen(CtUi.Scanning(land, emptyList(), pc = true, showLand = true))
        }
    }
}
