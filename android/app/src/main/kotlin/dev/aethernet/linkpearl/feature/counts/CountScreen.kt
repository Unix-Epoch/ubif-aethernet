package dev.aethernet.linkpearl.feature.counts

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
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
import dev.aethernet.linkpearl.feature.pullbacks.ScanField
import dev.aethernet.linkpearl.feature.pullbacks.Snap
import dev.aethernet.linkpearl.feature.pullbacks.SnapLook
import dev.aethernet.linkpearl.feature.pullbacks.SnapPhoto
import dev.aethernet.linkpearl.feature.pullbacks.SnapSummary

/** [onItem] / [onSerial]: a long press, to look it up in Retrace (serial: its item, when known, and the serial). */
data class CountActions(
    val onBack: () -> Unit = {},
    val onCode: (String) -> Unit = {},
    val onSnap: (List<String>) -> Unit = {},
    val onLand: (Boolean) -> Unit = {},
    val onItem: (String) -> Unit = {},
    val onSerial: (String?, String) -> Unit = { _, _ -> },
)

/**
 * Count, stateless: the PC's inventory count, scanned here. [camera] draws the viewfinder (null = typing only). Each scan shows its
 * item's set (every serial Portal expects of it, the counted ones marked) and the browser's answer; Lay of the Land shows what is
 * still missing and what Portal didn't expect. A long press on an item or a serial anywhere opens it in Retrace.
 */
@Composable
fun CountScreen(
    state: CtUi,
    actions: CountActions = CountActions(),
    modifier: Modifier = Modifier,
    camera: (@Composable (onCode: (String) -> Unit, snap: CameraSnap) -> Unit)? = null,
) {
    val c = Lp.colors
    val navInset = LocalNavInset.current
    // Snap: the last photo, shown in place of the camera until Done; [again] takes the next one as soon as the camera is back.
    var snap by remember { mutableStateOf<Snap?>(null) }
    var again by remember { mutableStateOf(false) }
    if (state !is CtUi.Scanning && snap != null) snap = null
    val cameraSnap = CameraSnap({ s -> again = false; snap = s; actions.onSnap(s.values) }, again)
    var typing by remember { mutableStateOf(camera == null) }
    val land = (state as? CtUi.Scanning)?.showLand == true
    BackHandler(enabled = land) { actions.onLand(false) }
    Column(modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = LpSpacing.Gutter - 4.dp, end = LpSpacing.Gutter, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            LpIconButton(LpIcons.Back, "Back", { if (land) actions.onLand(false) else actions.onBack() }, Modifier.padding(end = 4.dp))
            Text(if (land) "Lay of the Land" else "Count", style = LpType.Screen, color = c.fg, maxLines = 1, modifier = Modifier.weight(1f).semantics { heading() })
            if (state is CtUi.Scanning && !land) Row(
                Modifier.glass().padding(start = 6.dp, end = 12.dp, top = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                PcBadge(state.pc)
                Text("${Fmt.count(state.land.scanned)} / ${Fmt.count(state.land.expected)}", style = LpType.Chip, color = c.fg, maxLines = 1)
            }
        }
        Column(Modifier.weight(1f).fillMaxWidth().padding(horizontal = LpSpacing.Gutter), verticalArrangement = Arrangement.spacedBy(LpSpacing.M)) {
            when (state) {
                is CtUi.None -> StateMessage(if (state.stopped) "Stopped on the PC" else "No count from the PC", Modifier.fillMaxWidth().padding(top = 40.dp))
                is CtUi.Scanning -> if (land) LandBody(state.land, actions) else ScanBody(state, actions, camera, typing, snap, cameraSnap)
            }
        }
        if (state is CtUi.Scanning) Row(
            Modifier.fillMaxWidth().padding(horizontal = LpSpacing.Gutter).padding(top = 8.dp, bottom = 16.dp + navInset),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (land) PillButton("Scan", { actions.onLand(false) }, Modifier.weight(1f))
            else if (snap != null) {
                PillButton("Snap again", { snap = null; again = true }, Modifier.weight(1f), tonal = true)
                PillButton("Done", { snap = null }, Modifier.weight(1f))
            } else {
                if (camera != null) PillButton(if (typing) "Camera" else "Type", { typing = !typing }, Modifier.weight(1f), tonal = true)
                PillButton("Lay of the Land", { actions.onLand(true) }, Modifier.weight(1f), tonal = true)
            }
        }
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
    snap: Snap?, cameraSnap: CameraSnap,
) {
    val c = Lp.colors
    val haptics = rememberHaptics()
    val last = s.scans.firstOrNull()
    LaunchedEffect(last?.code, last?.state) {
        when (last?.state) { CtScanState.Counted -> haptics.confirm(); CtScanState.Unexpected, CtScanState.Failed -> haptics.reject(); else -> {} }
    }
    if (snap != null) {
        // Counted (or already counted) green, unexpected or failed red, still on its way dashed.
        val look = { code: String ->
            when (s.scans.firstOrNull { it.code.equals(code, true) }?.state) {
                CtScanState.Counted -> SnapLook.Good
                CtScanState.Unexpected, CtScanState.Failed -> SnapLook.Bad
                CtScanState.Sending -> SnapLook.Other
                null -> s.land.find(code)?.let { (item, k) -> if (item.counted.getOrElse(k) { false }) SnapLook.Good else null } ?: SnapLook.Other
            }
        }
        SnapPhoto(snap, look, Modifier.fillMaxWidth().height(260.dp).clip(LpShapes.Card))
        SnapSummary(snap, look, good = "counted", other = "sending")
    } else if (camera != null && !typing) Box(Modifier.fillMaxWidth().height(180.dp).clip(LpShapes.Card)) { camera({ actions.onCode(it) }, cameraSnap) }
    if (snap == null && (typing || camera == null)) ScanField(s.scans.size, { actions.onCode(it) }, placeholder = "Scan serial")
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
private fun ScanRow(scan: CtScan, pc: Boolean, modifier: Modifier = Modifier) {
    val c = Lp.colors
    Row(
        modifier.fillMaxWidth().clip(LpShapes.Card).background(c.surf3).padding(horizontal = 14.dp, vertical = 10.dp),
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

@Composable
private fun ColumnScope.LandBody(land: CtLand, actions: CountActions) {
    var tab by remember { mutableIntStateOf(0) }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Stat("Expected", land.expected, false, Modifier.weight(1f))
        Stat("Scanned", land.scanned, false, Modifier.weight(1f))
        Stat("Missing", land.missing, land.missing > 0, Modifier.weight(1f))
        Stat("Unexpected", land.unexpected, land.unexpected > 0, Modifier.weight(1f))
    }
    LpSegmented(listOf("Missing", "Unexpected"), tab, { tab = it }, Modifier.fillMaxWidth())
    val missing = remember(land) { land.items.filter { it.missing.isNotEmpty() }.sortedWith(compareByDescending<CtItem> { it.missing.size }.thenBy { it.name }) }
    val odd = remember(land) { land.odd.groupBy { it.bucket }.toList() }
    LazyColumn(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (tab == 0) {
            if (missing.isEmpty()) item { StateMessage("Every expected serial has been scanned", Modifier.fillMaxWidth().padding(top = 24.dp)) }
            items(missing, key = { "m" + it.itemId }) { item ->
                Group(item.name.ifBlank { item.itemId }, item.group, "${Fmt.count(item.missing.size)} of ${Fmt.count(item.serials.size)}",
                    item.missing, Modifier.longPress("Open in Retrace") { actions.onItem(item.itemId) }) { serial -> actions.onSerial(item.itemId, serial) }
            }
        } else {
            if (odd.isEmpty()) item { StateMessage("No unexpected scans", Modifier.fillMaxWidth().padding(top = 24.dp)) }
            items(odd, key = { "u" + it.first }) { (bucket, list) ->
                Group(Counts.bucketName(bucket), null, Fmt.count(list.size), list.map { it.serial }, Modifier) { serial -> actions.onSerial(null, serial) }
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

/** An item (or a bucket) and its serials. [headModifier] takes the long press on the title. */
@Composable
private fun Group(title: String, group: String?, count: String, serials: List<String>, headModifier: Modifier, onSerial: (String) -> Unit) {
    val c = Lp.colors
    Column(Modifier.fillMaxWidth().clip(LpShapes.Card).background(c.surf3).padding(horizontal = 14.dp, vertical = 12.dp)) {
        Column(headModifier.fillMaxWidth()) {
            Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(title, style = LpType.BodyStrong, color = c.fg, modifier = Modifier.weight(1f))
                Text(count, style = LpType.Chip, color = c.soft, maxLines = 1)
            }
            if (!group.isNullOrBlank()) Text(group, style = LpType.Caption, color = c.soft, maxLines = 1)
        }
        FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            serials.forEach { serial -> SerialChip(serial, SerialLook.Plain, Modifier.longPress("Open in Retrace") { onSerial(serial) }) }
        }
    }
}
