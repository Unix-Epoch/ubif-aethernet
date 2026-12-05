package dev.aethernet.linkpearl.feature.counts

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.mutableFloatStateOf
import dev.aethernet.linkpearl.core.nav.HingeTwoPane
import dev.aethernet.linkpearl.core.nav.LocalAdaptive
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.stateDescription
import dev.aethernet.linkpearl.core.design.LpIcon
import dev.aethernet.linkpearl.feature.workorders.FilterChip
import dev.aethernet.linkpearl.feature.workorders.SearchField
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.aethernet.linkpearl.core.design.Fmt
import dev.aethernet.linkpearl.core.design.Lp
import dev.aethernet.linkpearl.core.design.LpCard
import dev.aethernet.linkpearl.core.design.LpChip
import dev.aethernet.linkpearl.core.design.LpDisplay
import dev.aethernet.linkpearl.core.design.LpIconButton
import dev.aethernet.linkpearl.core.design.LpIcons
import dev.aethernet.linkpearl.core.design.LpSegmented
import dev.aethernet.linkpearl.core.design.LpShapes
import dev.aethernet.linkpearl.core.design.LpSpacing
import dev.aethernet.linkpearl.core.design.LpType
import dev.aethernet.linkpearl.core.design.PillButton
import dev.aethernet.linkpearl.core.design.StateMessage
import dev.aethernet.linkpearl.core.design.Tone
import dev.aethernet.linkpearl.core.design.glass
import dev.aethernet.linkpearl.core.design.rememberHaptics
import dev.aethernet.linkpearl.core.nav.LocalNavInset
import dev.aethernet.linkpearl.feature.pullbacks.CameraSnap
import dev.aethernet.linkpearl.feature.pullbacks.Message
import dev.aethernet.linkpearl.feature.pullbacks.PcBadge
import dev.aethernet.linkpearl.feature.pullbacks.ProgressChip
import dev.aethernet.linkpearl.feature.pullbacks.ScanInput
import dev.aethernet.linkpearl.feature.workorders.OutlineButton
import dev.aethernet.linkpearl.feature.pullbacks.Snap
import dev.aethernet.linkpearl.feature.pullbacks.SnapLook
import dev.aethernet.linkpearl.feature.pullbacks.SnapPhoto
import dev.aethernet.linkpearl.feature.pullbacks.SnapSummary

/** [onItem] / [onSerial]: a long press, to look it up in Retrace (serial: its item, when known, and the serial). */
data class CountActions(
    val onBack: () -> Unit = {},
    val onCode: (String) -> Unit = {},
    val onSnap: (List<String>) -> Unit = {},
    val onItem: (String) -> Unit = {},
    val onSerial: (String?, String) -> Unit = { _, _ -> },
)

/**
 * Count, stateless: the PC's inventory count, scanned here, with Lay of the Land on screen at the same time. [camera] draws the
 * viewfinder (null = typing only). One pane (folded): the camera and the latest scans above a divider, Lay of the Land below it
 * with the scanned item's set first; dragging the divider up shrinks the camera and shows Lay of the Land's search, categories and
 * sort. Two panes (unfolded): scanning on one side of the fold, Lay of the Land on the other. A long press on an item or a serial
 * anywhere opens it in Retrace.
 */
@Composable
fun CountScreen(
    state: CtUi,
    actions: CountActions = CountActions(),
    modifier: Modifier = Modifier,
    camera: (@Composable (onCode: (String) -> Unit, snap: CameraSnap) -> Unit)? = null,
) {
    // Snap: the last photo, shown in place of the camera until Done; [again] takes the next one as soon as the camera is back.
    var snap by remember { mutableStateOf<Snap?>(null) }
    var again by remember { mutableStateOf(false) }
    if (state !is CtUi.Scanning && snap != null) snap = null
    val cameraSnap = CameraSnap({ s -> again = false; snap = s; actions.onSnap(s.values) }, again)
    var typing by remember { mutableStateOf(camera == null) }
    val bottom = Modifier.padding(horizontal = LpSpacing.Gutter).padding(bottom = 16.dp + LocalNavInset.current)
    val snapButtons: @Composable () -> Unit = {
        Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlineButton("Snap again", null, { snap = null; again = true }, Modifier.weight(1f))
            PillButton("Done", { snap = null }, Modifier.weight(1f))
        }
    }
    if (state !is CtUi.Scanning) {
        Column(modifier.fillMaxSize()) {
            TopBar("Count", actions.onBack)
            StateMessage(if ((state as CtUi.None).stopped) "Stopped on the PC" else "No count from the PC", icon = LpIcons.Link,
                modifier = Modifier.fillMaxWidth().padding(horizontal = LpSpacing.Gutter).padding(top = 40.dp))
        }
        return
    }
    val chip: @Composable () -> Unit = { ProgressChip("${Fmt.count(state.land.scanned)} / ${Fmt.count(state.land.expected)}") { PcBadge(state.pc) } }
    if (LocalAdaptive.current.isTwoPane) HingeTwoPane(
        first = {
            Column(Modifier.fillMaxSize()) {
                TopBar("Count", actions.onBack, chip)
                Column(Modifier.weight(1f).fillMaxWidth().then(bottom), verticalArrangement = Arrangement.spacedBy(LpSpacing.M)) {
                    ScanBody(state, actions, camera, typing, { typing = it }, snap, cameraSnap)
                    if (snap != null) snapButtons()
                }
            }
        },
        second = {
            Column(Modifier.fillMaxSize()) {
                TopBar("Lay of the Land", null)
                Column(Modifier.weight(1f).fillMaxWidth().then(bottom), verticalArrangement = Arrangement.spacedBy(LpSpacing.M)) {
                    LandBody(state.land, actions, tools = true, hot = state.set?.item?.itemId)
                }
            }
        },
        modifier = modifier.fillMaxSize(),
    ) else Column(modifier.fillMaxSize()) {
        TopBar("Count", actions.onBack, chip)
        FoldedBody(state, actions, camera, typing, { typing = it }, snap, cameraSnap, Modifier.weight(1f).padding(bottom = if (snap != null) 0.dp else 16.dp + LocalNavInset.current))
        if (snap != null) Box(bottom) { snapButtons() }
    }
}

@Composable
private fun TopBar(title: String, onBack: (() -> Unit)?, end: (@Composable () -> Unit)? = null) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = if (onBack != null) LpSpacing.Gutter - 4.dp else LpSpacing.Gutter, end = LpSpacing.Gutter, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) LpIconButton(LpIcons.Back, "Back", onBack, Modifier.padding(end = 4.dp))
        Text(title, style = LpType.Screen, color = Lp.colors.fg, maxLines = 1, modifier = Modifier.weight(1f).semantics { heading() })
        end?.invoke()
    }
}

/** The camera's height on one pane: with the divider down, and dragged up. */
private val CAM_DOWN = 140.dp
private val CAM_UP = 88.dp

/**
 * One pane: the camera (or a Snap's photo) and the latest scans, a divider, then Lay of the Land. Dragging the divider up (or
 * tapping it) shrinks the camera to a strip, keeps only the newest scan, and shows Lay of the Land's search, categories and sort.
 */
@Composable
private fun FoldedBody(
    s: CtUi.Scanning, actions: CountActions, camera: (@Composable ((String) -> Unit, CameraSnap) -> Unit)?, typing: Boolean,
    onTyping: (Boolean) -> Unit, snap: Snap?, cameraSnap: CameraSnap, modifier: Modifier,
) {
    var up by rememberSaveable { mutableStateOf(false) }
    val haptics = rememberHaptics()
    val last = s.scans.firstOrNull()
    LaunchedEffect(last?.code, last?.state) {
        when (last?.state) { CtScanState.Counted -> haptics.confirm(); CtScanState.Unexpected, CtScanState.Failed -> haptics.reject(); else -> {} }
    }
    val camH = if (up) CAM_UP else CAM_DOWN
    Column(modifier.fillMaxWidth()) {
        Column(Modifier.fillMaxWidth().padding(horizontal = LpSpacing.Gutter), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (snap != null) {
                val look = snapLook(s)
                SnapPhoto(snap, look, Modifier.fillMaxWidth().height(camH).clip(LpShapes.Card))
                SnapSummary(snap, look, good = "counted", other = "sending")
            } else ScanInput(typing, onTyping, s.scans.size, { actions.onCode(it) }, "Scan serial",
                camera?.let { cam -> { cam({ actions.onCode(it) }, cameraSnap) } }, cameraHeight = camH)
            if (last?.state == CtScanState.Failed) Message(last.note ?: "Couldn't count", last.code, bad = true)
            if (!s.pc && s.sending > 0) Message("PC offline · ${Fmt.count(s.sending)} waiting", null, bad = true)
            s.scans.take(if (up) 1 else 2).forEach { scan ->
                ScanRow(scan, s.pc, Modifier.longPress("Open in Retrace") { actions.onSerial(scan.itemId, scan.code) }, compact = true)
            }
        }
        ScanDivider(up) { up = it }
        Column(Modifier.weight(1f).fillMaxWidth().padding(horizontal = LpSpacing.Gutter), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            LandBody(s.land, actions, tools = up, pinned = if (snap == null) s.set else null)
        }
    }
}

/** The divider between scanning and Lay of the Land: drag (or tap) it up or down. */
@Composable
private fun ScanDivider(up: Boolean, onUp: (Boolean) -> Unit) {
    var dragged by remember { mutableFloatStateOf(0f) }
    Box(
        Modifier.fillMaxWidth().height(28.dp)
            .pointerInput(up) {
                detectVerticalDragGestures(
                    onDragStart = { dragged = 0f },
                    onDragEnd = { if (dragged < -24f) onUp(true) else if (dragged > 24f) onUp(false) },
                ) { _, dy -> dragged += dy }
            }
            .clickable(role = Role.Button, onClickLabel = if (up) "Show more camera" else "Show more of Lay of the Land") { onUp(!up) },
        contentAlignment = Alignment.Center,
    ) { Box(Modifier.size(width = 40.dp, height = 5.dp).clip(RoundedCornerShape(3.dp)).background(Lp.colors.outline)) }
}

/** How a Snap's codes look: counted (or already counted) green, unexpected or failed red, still on its way dashed. */
private fun snapLook(s: CtUi.Scanning): (String) -> SnapLook = { code ->
    when (s.scans.firstOrNull { it.code.equals(code, true) }?.state) {
        CtScanState.Counted -> SnapLook.Good
        CtScanState.Unexpected, CtScanState.Failed -> SnapLook.Bad
        CtScanState.Sending -> SnapLook.Other
        null -> s.land.find(code)?.let { (item, k) -> if (item.counted.getOrElse(k) { false }) SnapLook.Good else null } ?: SnapLook.Other
    }
}

/** A long press (with its haptic), also offered to TalkBack. */
@Composable
private fun Modifier.longPress(label: String, onLong: () -> Unit): Modifier {
    val haptic = LocalHapticFeedback.current
    return this
        .pointerInput(onLong) { detectTapGestures(onLongPress = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); onLong() }) }
        .semantics { onLongClick(label) { onLong(); true } }
}

@Composable
private fun ColumnScope.ScanBody(
    s: CtUi.Scanning, actions: CountActions, camera: (@Composable ((String) -> Unit, CameraSnap) -> Unit)?, typing: Boolean,
    onTyping: (Boolean) -> Unit, snap: Snap?, cameraSnap: CameraSnap,
) {
    val c = Lp.colors
    val haptics = rememberHaptics()
    val last = s.scans.firstOrNull()
    LaunchedEffect(last?.code, last?.state) {
        when (last?.state) { CtScanState.Counted -> haptics.confirm(); CtScanState.Unexpected, CtScanState.Failed -> haptics.reject(); else -> {} }
    }
    if (snap != null) {
        val look = snapLook(s)
        SnapPhoto(snap, look, Modifier.fillMaxWidth().height(260.dp).clip(LpShapes.Card))
        SnapSummary(snap, look, good = "counted", other = "sending")
    } else ScanInput(typing, onTyping, s.scans.size, { actions.onCode(it) }, "Scan serial", camera?.let { cam -> { cam({ actions.onCode(it) }, cameraSnap) } })
    if (last?.state == CtScanState.Failed) Message(last.note ?: "Couldn't count", last.code, bad = true)
    if (snap == null) s.set?.let { SetCard(it, actions) }
    if (!s.pc && s.sending > 0) Message("PC offline · ${Fmt.count(s.sending)} waiting", null, bad = true)
    LazyColumn(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        items(s.scans, key = { "s" + it.code }) { scan ->
            ScanRow(scan, s.pc, Modifier.longPress("Open in Retrace") { actions.onSerial(scan.itemId, scan.code) })
        }
    }
}

/** The scanned item's set: every expected serial, counted ones green, the one just scanned in the accent colour. */
@Composable
private fun SetCard(set: CtSet, actions: CountActions) {
    val c = Lp.colors
    val item = set.item
    LpCard {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth().longPress("Open in Retrace") { actions.onItem(item.itemId) }) {
            Text(item.name.ifBlank { item.itemId }, style = LpType.Label, color = c.soft, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            LpChip("${Fmt.count(item.countedCount)} / ${Fmt.count(item.serials.size)}", tone = if (item.countedCount == item.serials.size) Tone.Good else Tone.Accent)
        }
        FlowRow(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            item.serials.forEachIndexed { k, serial ->
                val now = k == set.current
                val counted = item.counted.getOrElse(k) { false }
                SerialChip(serial, if (now) SerialLook.Now else if (counted) SerialLook.Counted else SerialLook.Missing,
                    Modifier.longPress("Open in Retrace") { actions.onSerial(item.itemId, serial) })
            }
        }
    }
}

private enum class SerialLook { Now, Counted, Missing, Plain }

@Composable
private fun SerialChip(serial: String, look: SerialLook, modifier: Modifier = Modifier) {
    val c = Lp.colors
    val shape = RoundedCornerShape(10.dp)
    val base = modifier.clip(shape)
    val m = when (look) {
        SerialLook.Now -> base.background(c.acc)
        SerialLook.Counted -> base.background(c.goodBg)
        SerialLook.Missing -> base.border(1.5.dp, c.outline, shape)
        SerialLook.Plain -> base.background(c.surf3)
    }
    Text(
        serial, style = LpType.Caption.copy(fontFamily = LpDisplay), maxLines = 1, textAlign = TextAlign.Center,
        color = when (look) { SerialLook.Now -> c.onAcc; SerialLook.Counted -> c.good; SerialLook.Missing -> c.soft; SerialLook.Plain -> c.fg },
        modifier = m.padding(horizontal = 8.dp, vertical = 5.dp),
    )
}

@Composable
private fun ScanRow(scan: CtScan, pc: Boolean, modifier: Modifier = Modifier, compact: Boolean = false) {
    val c = Lp.colors
    Row(
        modifier.fillMaxWidth().clip(LpShapes.Card).background(c.surf3).padding(horizontal = 14.dp, vertical = if (compact) 6.dp else 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(scan.code, style = LpType.BodyStrong.copy(fontFamily = LpDisplay), color = c.fg, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (scan.state == CtScanState.Unexpected && scan.note != null) Text(scan.note, style = LpType.Caption, color = c.soft, maxLines = 1)
        }
        when (scan.state) {
            CtScanState.Sending -> LpChip(if (pc) "Sending" else "Waiting", tone = Tone.Warn)
            CtScanState.Counted -> LpChip("Counted", tone = Tone.Good)
            CtScanState.Unexpected -> LpChip("Unexpected", tone = Tone.Bad)
            CtScanState.Failed -> LpChip("Failed", tone = Tone.Bad)
        }
    }
}

// ---------------------------------------------------------------- Lay of the Land

/**
 * Lay of the Land. [tools]: search, categories and sort (without them, the list alone). [pinned]: the scanned item's set, shown
 * first with every serial (counted, missing, the one just scanned). [hot]: an item to highlight in the list.
 */
@Composable
private fun ColumnScope.LandBody(land: CtLand, actions: CountActions, tools: Boolean = true, pinned: CtSet? = null, hot: String? = null) {
    val c = Lp.colors
    var tab by rememberSaveable { mutableIntStateOf(0) }
    var query by rememberSaveable { mutableStateOf("") }
    var cat by rememberSaveable { mutableStateOf<String?>(null) }
    var sort by rememberSaveable { mutableStateOf(CtSort.Missing) }
    val open = remember { mutableStateMapOf<String, Boolean>() } // expanded entries; collapsed by default, as in the browser
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Stat("Expected", land.expected, false, Modifier.weight(1f))
        Stat("Scanned", land.scanned, false, Modifier.weight(1f))
        Stat("Missing", land.missing, land.missing > 0, Modifier.weight(1f))
        Stat("Unexpected", land.unexpected, land.unexpected > 0, Modifier.weight(1f))
    }
    LpSegmented(listOf("Missing", "Unexpected"), tab, { tab = it }, Modifier.fillMaxWidth())
    val cats = remember(land) { Land.categories(land) }
    val catOn = cat?.takeIf { g -> cats.any { it.first == g } } // a category with nothing left missing drops back to All
    // Without the tools, the search and category don't apply (the sort, kept from before, does).
    val q = if (tools) query else ""
    val catUsed = if (tools) catOn else null
    val pin = pinned?.takeIf { tab == 0 }
    val rows = remember(land, tab, q, catUsed, sort, pin?.item?.itemId) {
        (if (tab == 0) Land.missing(land, catUsed, q, sort) else Land.unexpected(land, q)).filter { (it as? CtRow.Entry)?.item?.itemId.let { id -> id == null || id != pin?.item?.itemId } }
    }
    val entries = rows.filterIsInstance<CtRow.Entry>()
    val anyClosed = entries.any { open[it.key] != true }
    LazyColumn(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (pin != null) item(key = "set") { SetEntry(pin, actions) }
        if (tools) item(key = "search") { SearchField(query, unlocked = true, onQuery = { query = it }, onClear = { query = "" }, onUnlock = {}, placeholder = "Serial or item") }
        if (tools && tab == 0 && cats.isNotEmpty()) item(key = "cats") {
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip("All", land.missing, catOn == null) { cat = null }
                cats.forEach { (g, n) -> FilterChip(g, n, catOn == g) { cat = if (catOn == g) null else g } }
            }
        }
        if (tools && (entries.isNotEmpty() || tab == 0)) item(key = "tools") {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                if (tab == 0) SortControl(sort) { sort = it }
                Spacer(Modifier.weight(1f))
                if (entries.isNotEmpty()) Text(if (anyClosed) "Expand all" else "Collapse all", style = LpType.Body, color = c.soft, maxLines = 1,
                    modifier = Modifier.heightIn(min = LpSpacing.Touch).clip(LpShapes.Pill).clickable(role = Role.Button) { entries.forEach { open[it.key] = anyClosed } }
                        .wrapContentHeight(Alignment.CenterVertically).padding(horizontal = 8.dp))
            }
        }
        if (entries.isEmpty() && pin == null) item(key = "empty") {
            StateMessage(
                when { tab == 0 && land.items.none { it.missing.isNotEmpty() } -> "Every expected serial has been scanned"; tab == 1 && land.odd.isEmpty() -> "No unexpected scans"; else -> "Nothing matches" },
                Modifier.fillMaxWidth().padding(top = 24.dp),
            )
        }
        items(rows, key = { it.key }) { row ->
            when (row) {
                is CtRow.Section -> Text("${row.title} · ${Fmt.count(row.missing)} missing", style = LpType.Label, color = c.fg, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.fillMaxWidth().padding(top = 8.dp, start = 4.dp).semantics { heading() })
                is CtRow.Entry -> {
                    val item = row.item
                    Group(row.title, row.group, row.total, row.shown, open[row.key] == true, { open[row.key] = open[row.key] != true },
                        item?.let { { actions.onItem(it.itemId) } }, hot = item != null && item.itemId == hot) { serial -> actions.onSerial(item?.itemId, serial) }
                }
            }
        }
    }
}

/** Sort for the Missing list: the current order, and a menu of the others. */
@Composable
private fun SortControl(sort: CtSort, onPick: (CtSort) -> Unit) {
    val c = Lp.colors
    var menu by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier.heightIn(min = LpSpacing.Touch).clip(LpShapes.Pill).clickable(role = Role.DropdownList) { menu = true }
                .semantics { contentDescription = "Sort: ${sort.label}" }.padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(sort.label, style = LpType.Body, color = c.soft, maxLines = 1)
            LpIcon(LpIcons.ChevronDown, null, size = 20.dp, tint = c.soft)
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, containerColor = c.surf2) {
            CtSort.entries.forEach { s ->
                DropdownMenuItem(
                    text = { Text(s.label, style = LpType.Body, color = c.fg) }, onClick = { menu = false; onPick(s) },
                    trailingIcon = if (s == sort) ({ LpIcon(LpIcons.Check, null, size = 20.dp, tint = c.fg) }) else null,
                )
            }
        }
    }
}

@Composable
private fun Stat(label: String, value: Int, bad: Boolean, modifier: Modifier = Modifier) {
    val c = Lp.colors
    Column(modifier.clip(LpShapes.Card).background(c.surf3).padding(horizontal = 8.dp, vertical = 8.dp)) {
        Text(Fmt.count(value), style = LpType.ValueMedium, color = if (bad) c.bad else c.fg, maxLines = 1)
        Text(label, style = LpType.Caption, color = c.soft, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * An item (or a bucket) and its serials, shown when [expanded]. A tap on the title shows or hides them; [onLong] (an item's) takes a
 * long press on the title, to open it in Retrace.
 */
@Composable
private fun Group(
    title: String, group: String?, count: String, serials: List<String>, expanded: Boolean, onToggle: () -> Unit, onLong: (() -> Unit)?,
    hot: Boolean = false, onSerial: (String) -> Unit,
) {
    val c = Lp.colors
    val haptic = LocalHapticFeedback.current
    Column(Modifier.fillMaxWidth().clip(LpShapes.Card).background(if (hot) c.accSoft else c.surf3).padding(horizontal = 14.dp, vertical = 12.dp)) {
        Row(
            Modifier.fillMaxWidth()
                .pointerInput(onLong, onToggle) {
                    detectTapGestures(onTap = { onToggle() }, onLongPress = if (onLong == null) null else { _ -> haptic.performHapticFeedback(HapticFeedbackType.LongPress); onLong() })
                }
                .semantics {
                    stateDescription = if (expanded) "Expanded" else "Collapsed"
                    onClick(if (expanded) "Hide serials" else "Show serials") { onToggle(); true }
                    if (onLong != null) onLongClick("Open in Retrace") { onLong(); true }
                },
            verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            LpIcon(LpIcons.ChevronDown, null, size = 20.dp, tint = c.soft, modifier = Modifier.rotate(if (expanded) 0f else -90f))
            Column(Modifier.weight(1f)) {
                Text(title, style = LpType.BodyStrong, color = c.fg)
                if (!group.isNullOrBlank()) Text(group, style = LpType.Caption, color = c.soft, maxLines = 1)
            }
            Text(count, style = LpType.Chip, color = c.soft, maxLines = 1)
        }
        if (expanded) FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            serials.forEach { serial -> SerialChip(serial, SerialLook.Plain, Modifier.longPress("Open in Retrace") { onSerial(serial) }) }
        }
    }
}

/** The scanned item's set at the top of Lay of the Land (one pane): every serial, counted ones green, the one just scanned in the accent colour. */
@Composable
private fun SetEntry(set: CtSet, actions: CountActions) {
    val c = Lp.colors
    val item = set.item
    Column(Modifier.fillMaxWidth().clip(LpShapes.Card).background(c.accSoft).padding(horizontal = 14.dp, vertical = 12.dp)) {
        Row(Modifier.fillMaxWidth().longPress("Open in Retrace") { actions.onItem(item.itemId) }, verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Column(Modifier.weight(1f)) {
                Text(item.name.ifBlank { item.itemId }, style = LpType.BodyStrong, color = c.fg)
                if (item.group.isNotBlank()) Text(item.group, style = LpType.Caption, color = c.soft, maxLines = 1)
            }
            Text("${Fmt.count(item.missing.size)} of ${Fmt.count(item.serials.size)}", style = LpType.Chip, color = c.soft, maxLines = 1)
        }
        FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            item.serials.forEachIndexed { k, serial ->
                SerialChip(serial, if (k == set.current) SerialLook.Now else if (item.counted.getOrElse(k) { false }) SerialLook.Counted else SerialLook.Missing,
                    Modifier.longPress("Open in Retrace") { actions.onSerial(item.itemId, serial) })
            }
        }
    }
}
