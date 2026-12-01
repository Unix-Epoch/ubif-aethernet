package dev.aethernet.linkpearl.feature.home

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.aethernet.linkpearl.core.data.HomeData
import dev.aethernet.linkpearl.core.data.StoreScope
import dev.aethernet.linkpearl.core.design.AsOfLine
import dev.aethernet.linkpearl.core.design.ChoiceRow
import dev.aethernet.linkpearl.core.design.Fmt
import dev.aethernet.linkpearl.core.design.Lp
import dev.aethernet.linkpearl.core.design.LpBottomSheet
import dev.aethernet.linkpearl.core.design.LpIconButton
import dev.aethernet.linkpearl.core.design.LpIcon
import dev.aethernet.linkpearl.core.design.LpIcons
import dev.aethernet.linkpearl.core.design.LpShapes
import dev.aethernet.linkpearl.core.design.LpSpacing
import dev.aethernet.linkpearl.core.design.LpType
import dev.aethernet.linkpearl.core.design.NoticeLine
import dev.aethernet.linkpearl.core.design.Skeleton
import dev.aethernet.linkpearl.core.design.StateMessage
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import dev.aethernet.linkpearl.core.design.LpPullToRefresh
import dev.aethernet.linkpearl.core.design.StoreAvatar
import dev.aethernet.linkpearl.core.design.enter
import dev.aethernet.linkpearl.core.design.glass
import dev.aethernet.linkpearl.core.design.pressScale
import dev.aethernet.linkpearl.core.design.storeColor
import dev.aethernet.linkpearl.core.nav.HingeTwoPane
import dev.aethernet.linkpearl.core.nav.LocalNavInset
import dev.aethernet.linkpearl.core.nav.LocalAdaptive

/**
 * Home, stateless: draws [state]. Phone width: one column (switcher, as-of line, cards). From 600dp: two panes on the fold
 * (sales, sales per labor hour and RFP total on the left; work orders, cleaning and by-age / by-store on the right).
 */
@Composable
fun HomeScreen(
    state: HomeUiState,
    onPickStore: (StoreScope) -> Unit,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier,
    onOpenTrends: () -> Unit = {},
    onOpenPrices: () -> Unit = {},
    onOpenScan: (() -> Unit)? = null,
) {
    var menu by remember { mutableStateOf(false) }
    val wide = LocalAdaptive.current.isTwoPane
    val scopeIndex = (state.scope as? StoreScope.One)?.let { one -> state.stores.indexOfFirst { it.id == one.id } }?.takeIf { it >= 0 }
    val switcher = @Composable { StoreSwitcher(storeLabel(state), onClick = { menu = true }, colorIndex = scopeIndex) }
    val navInset = LocalNavInset.current
    val refresh = @Composable { onOpenScan?.let { LpIconButton(LpIcons.Scan, "Scan", it) }; PricesButton(onOpenPrices); RefreshButton(state.busy, onRefresh) }
    val status = @Composable { Status(state, onRefresh, Modifier) }
    val d = state.data.takeIf { state.view == HomeView.Ok && it?.empty != true }

    if (!wide) {
        LpPullToRefresh(refreshing = state.busy, onRefresh = onRefresh, modifier = modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = LpSpacing.Gutter).padding(top = 8.dp, bottom = 24.dp + navInset), verticalArrangement = Arrangement.spacedBy(LpSpacing.M)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(Modifier.weight(1f)) { switcher() }
                refresh()
            }
            when (state.view) {
                HomeView.Loading -> { Skeleton(Modifier.padding(top = 2.dp), width = 120.dp); SkeletonCard(); SkeletonCard(chart = true); SkeletonCard() }
                HomeView.Error -> StateMessage("Couldn't load", icon = LpIcons.Warning, warn = true, actionLabel = "Retry", onAction = onRefresh)
                HomeView.Ok -> {
                    status()
                    if (state.data?.empty == true) StateMessage("No stores", icon = LpIcons.Store)
                    else if (d != null) {
                        SalesCard(d, false, Modifier.enter(0), onOpenTrends); SplhCard(d, false, Modifier.enter(1)); RfpCard(d, Modifier.enter(2))
                        LanesCard(d, false, Modifier.enter(3)); CleaningCard(d, false, Modifier.enter(4))
                    }
                }
            }
        }
        }
    } else {
        HingeTwoPane(
            modifier = modifier.fillMaxSize(),
            first = {
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = LpSpacing.Gutter).padding(top = 8.dp, bottom = 24.dp + navInset), verticalArrangement = Arrangement.spacedBy(LpSpacing.M)) {
                    Row(Modifier.heightIn(min = LpSpacing.Touch)) { switcher() }
                    when (state.view) {
                        HomeView.Loading -> { SkeletonCard(); SkeletonCard(chart = true); SkeletonCard() }
                        HomeView.Error -> StateMessage("Couldn't load", icon = LpIcons.Warning, warn = true, actionLabel = "Retry", onAction = onRefresh)
                        HomeView.Ok -> if (state.data?.empty == true) StateMessage("No stores", icon = LpIcons.Store) else if (d != null) { SalesCard(d, true, Modifier.enter(0), onOpenTrends); SplhCard(d, true, Modifier.enter(1)); RfpCard(d, Modifier.enter(2)) }
                    }
                }
            },
            second = {
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(end = LpSpacing.Gutter).padding(top = 8.dp, bottom = 24.dp + navInset), verticalArrangement = Arrangement.spacedBy(LpSpacing.M)) {
                    Row(Modifier.fillMaxWidth().heightIn(min = LpSpacing.Touch), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(Modifier.weight(1f)) {
                            if (state.view == HomeView.Loading) Skeleton(width = 120.dp) else if (state.view == HomeView.Ok) status()
                        }
                        refresh()
                    }
                    when (state.view) {
                        HomeView.Loading -> { SkeletonCard(chart = true); SkeletonCard() }
                        HomeView.Ok -> if (d != null) { LanesCard(d, true, Modifier.enter(1)); CleaningCard(d, true, Modifier.enter(2)); ExtraCard(d, Modifier.enter(3)) }
                        HomeView.Error -> Unit
                    }
                }
            },
        )
    }

    if (menu) {
        LpBottomSheet(onDismiss = { menu = false }) {
            ChoiceRow("All stores", state.scope == StoreScope.All, { menu = false; onPickStore(StoreScope.All) })
            state.stores.forEach { s ->
                ChoiceRow(s.label, state.scope == StoreScope.One(s.id), { menu = false; onPickStore(StoreScope.One(s.id)) })
            }
        }
    }
}

private fun storeLabel(state: HomeUiState): String = when (val s = state.scope) {
    StoreScope.All -> "All stores"
    is StoreScope.One -> state.stores.firstOrNull { it.id == s.id }?.label ?: Fmt.storeLabel(s.id, null)
}

/** The freshness line: As of / stale banner / offline / couldn't refresh. */
@Composable
private fun Status(state: HomeUiState, onRetry: () -> Unit, modifier: Modifier) {
    val d: HomeData = state.data ?: return
    if (d.empty) return
    val whenText = Fmt.clock(d.asOf, d.tz, d.today)
    val age = Fmt.minutesBetween(d.asOf, d.now)
    when {
        state.offline -> NoticeLine(Fmt.offline(whenText), LpIcons.WifiOff, modifier.fillMaxWidth())
        state.failed -> NoticeLine(Fmt.couldntRefresh(whenText), LpIcons.Clock, modifier.fillMaxWidth(), warn = true, actionLabel = "Retry", onAction = onRetry)
        d.stale && d.behind == null && age != null -> NoticeLine(Fmt.stale(Fmt.ago(age), whenText), LpIcons.Clock, modifier.fillMaxWidth(), warn = true)
        else -> AsOfLine(Fmt.asOf(whenText, d.behind?.let { it.name ?: "#${it.id}" }), modifier, warn = d.behind != null)
    }
}

/** The store switcher: a 48dp glass pill with the store's avatar (or the store icon for All stores), the name and a chevron. Opens the store sheet. */
@Composable
fun StoreSwitcher(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, colorIndex: Int? = null) {
    val c = Lp.colors
    val interaction = remember { MutableInteractionSource() }
    Row(
        modifier.heightIn(min = LpSpacing.Touch).widthIn(max = 360.dp).pressScale(interaction).glass()
            .clickable(interaction, LocalIndication.current, role = Role.DropdownList, onClick = onClick).semantics { contentDescription = "Store: $label" }
            .padding(start = 10.dp, end = 14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (colorIndex != null) StoreAvatar(label, storeColor(colorIndex), size = 28.dp)
        else Box(Modifier.size(28.dp).clip(CircleShape).background(c.accSoft), contentAlignment = Alignment.Center) { LpIcon(LpIcons.Store, null, size = 18.dp, tint = c.onAccSoft) }
        Text(label, Modifier.weight(1f, fill = false), style = LpType.Switcher, color = c.fg, maxLines = 1, overflow = TextOverflow.Ellipsis)
        LpIcon(LpIcons.ChevronDown, null, size = 22.dp, tint = c.soft)
    }
}

/** The tag button next to refresh: opens Prices for Home's store. */
@Composable
private fun PricesButton(onClick: () -> Unit) {
    LpIconButton(LpIcons.Tag, "Prices", onClick, Modifier.background(Lp.colors.accSoft, CircleShape), tint = Lp.colors.onAccSoft)
}

@Composable
private fun RefreshButton(busy: Boolean, onRefresh: () -> Unit) {
    val rotation = if (busy) {
        val t = rememberInfiniteTransition(label = "refresh")
        val r by t.animateFloat(0f, 360f, infiniteRepeatable(tween(1000, easing = LinearEasing), RepeatMode.Restart), label = "spin")
        r
    } else 0f
    LpIconButton(LpIcons.Refresh, "Refresh", onRefresh, rotation = rotation)
}
