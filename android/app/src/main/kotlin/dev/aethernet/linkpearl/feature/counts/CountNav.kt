package dev.aethernet.linkpearl.feature.counts

import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.navDeepLink
import dev.aethernet.linkpearl.core.di.AppContainer
import dev.aethernet.linkpearl.core.di.FeatureModule
import dev.aethernet.linkpearl.core.di.LocalAppContainer
import dev.aethernet.linkpearl.core.nav.Routes
import dev.aethernet.linkpearl.feature.linkshell.LinkshellClient
import dev.aethernet.linkpearl.feature.pullbacks.PullbackCamera
import dev.aethernet.linkpearl.feature.pullbacks.SERIAL_FORMATS

/** Inventory count scans over Linkshell: the phone's half. */
object CountsModule : FeatureModule {
    override fun install(c: AppContainer) {
        c.provide<CountLink> { CountLink(c.get<LinkshellClient>()) }
    }
}

/** `counts` (also `linkpearl://counts`), opened with Join on the Linkshell screen. A long press opens Retrace with [navigate]. */
fun NavGraphBuilder.countsGraph(navigate: (String) -> Unit) {
    composable(Routes.COUNTS, deepLinks = listOf(navDeepLink { uriPattern = Routes.deepLink(Routes.COUNTS) })) { CountsRoute(navigate) }
}

@Composable
fun CountsRoute(navigate: (String) -> Unit) {
    val c = LocalAppContainer.current
    val back = LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
    val link = c.get<CountLink>()
    val vm: CountViewModel = viewModel(factory = viewModelFactory { initializer { CountViewModel(link) } })
    val ui by vm.state.collectAsStateWithLifecycle()
    // Retrace looks in the count's store (the link's when the count doesn't say).
    val store = { (ui as? CtUi.Scanning)?.land?.store?.toIntOrNull() ?: link.state.value.link?.store }
    CountScreen(
        ui,
        CountActions(
            onBack = { back?.onBackPressed() }, onCode = vm::onCode, onSnap = { codes -> codes.forEach(vm::onCode) }, onLand = vm::showLand,
            onItem = { item -> store()?.let { navigate(Routes.retraceItem(it, item)) } },
            onSerial = { item, serial -> store()?.let { navigate(Routes.retraceLabel(it, Counts.label(item, serial))) } },
        ),
        // Serial labels: Code 128, 39 and 93.
        camera = { onCode, snap -> PullbackCamera("", onCode, SERIAL_FORMATS, onSnap = snap.onSnap, snapNow = snap.now) },
    )
}
