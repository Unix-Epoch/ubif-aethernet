package dev.aethernet.linkpearl.feature.retrace

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.aethernet.linkpearl.core.design.Lp
import dev.aethernet.linkpearl.core.design.LpCard
import dev.aethernet.linkpearl.core.design.LpIcon
import dev.aethernet.linkpearl.core.design.LpIconButton
import dev.aethernet.linkpearl.core.design.LpIcons
import dev.aethernet.linkpearl.core.design.LpShapes
import dev.aethernet.linkpearl.core.design.LpType
import dev.aethernet.linkpearl.core.design.NoticeLine
import dev.aethernet.linkpearl.core.design.Skeleton
import dev.aethernet.linkpearl.core.design.rememberHaptics
import dev.aethernet.linkpearl.feature.workorders.DashedChip
import dev.aethernet.linkpearl.feature.workorders.LocalWoClock
import dev.aethernet.linkpearl.feature.workorders.Problem
import dev.aethernet.linkpearl.feature.workorders.WoFmt
import dev.aethernet.linkpearl.feature.workorders.WoSheet
import dev.aethernet.linkpearl.feature.workorders.problemText

/*
 * Tags and research notes on a serial (`tracker-worker/src/retrace-tags.js`): the card on a label's page (its tags, + Tag, its notes newest
 * first, a field to add one) and the Tags sheet (tick a tag on or off, or make one with a colour).
 */

private const val NAME_MAX = 40
private const val NOTE_MAX = 2000

/** A tag: its colour as the tint, the name always with it. */
@Composable
fun RtTagChip(tag: RtTag, modifier: Modifier = Modifier) {
    val c = Lp.colors
    val base = Color(RtTagColors.argb(tag.color))
    val ink = if (c.isDark) lerp(base, Color.White, 0.45f) else base
    Box(modifier.heightIn(min = 30.dp).background(base.copy(alpha = if (c.isDark) 0.22f else 0.13f), LpShapes.Pill).padding(horizontal = 12.dp, vertical = 5.dp), contentAlignment = Alignment.Center) {
        Text(tag.name, style = LpType.Chip, color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** The label page's tags and notes card. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RtMarksCard(tags: List<RtTag>, notes: List<RtNote>, marks: RtMarksUi, actions: RetraceDetailActions) {
    val c = Lp.colors
    val zone = LocalWoClock.current.zone
    LpCard {
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            tags.forEach { RtTagChip(it, Modifier.align(Alignment.CenterVertically)) }
            DashedChip("Tag", LpIcons.Plus, actions.onOpenTags, Modifier.align(Alignment.CenterVertically), description = "Tags")
        }
        notes.forEach { n ->
            Spacer(Modifier.height(10.dp))
            Column(Modifier.fillMaxWidth().background(c.surf3.copy(alpha = 0.6f), LpShapes.Row).padding(horizontal = 12.dp, vertical = 10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(n.by ?: "—", style = LpType.Small, color = c.fg, modifier = Modifier.weight(1f), maxLines = 1)
                    Text(WoFmt.shortDayTime(n.at, zone), style = LpType.Small, color = c.soft, maxLines = 1)
                }
                Spacer(Modifier.height(3.dp))
                Text(n.text, style = LpType.Body, color = c.fg)
            }
        }
        Spacer(Modifier.height(10.dp))
        NoteField(marks, actions.onAddNote)
    }
}

@Composable
private fun NoteField(marks: RtMarksUi, onAdd: (String) -> Boolean) {
    val c = Lp.colors
    var text by remember { mutableStateOf("") }
    LaunchedEffect(marks.noteSaved) { if (marks.noteSaved > 0) text = "" }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).border(1.5.dp, c.outline, LpShapes.Pill).padding(start = 18.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(Modifier.weight(1f).padding(vertical = 12.dp), contentAlignment = Alignment.CenterStart) {
            if (text.isEmpty()) Text("Add a note", style = LpType.Row, color = c.soft, maxLines = 1)
            BasicTextField(
                value = text, onValueChange = { text = it.take(NOTE_MAX) },
                textStyle = LpType.Row.copy(color = c.fg), cursorBrush = SolidColor(c.acc),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Add a note" },
            )
        }
        if (text.isNotBlank()) LpIconButton(LpIcons.Check, "Save note", { if (!marks.saving) onAdd(text) })
    }
}

/** The Tags sheet: every tag, ticked when it is on this serial; a new tag with its colour at the bottom. */
@Composable
fun RtTagsSheet(on: List<RtTag>, marks: RtMarksUi, actions: RetraceDetailActions) {
    if (!marks.sheetOpen) return
    val c = Lp.colors
    val haptics = rememberHaptics()
    val onIds = on.map { it.id }.toSet()
    WoSheet("Tags", actions.onCloseTags) {
        Column(Modifier.fillMaxWidth().heightIn(max = 420.dp).verticalScroll(rememberScrollState())) {
            val all = marks.allTags
            when {
                marks.sheetLoading && all == null -> repeat(3) { Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) { Skeleton(width = 160.dp, height = 18.dp) } }
                marks.sheetFailed && all == null -> NoticeLine(problemText(Problem.Server), LpIcons.Warning, Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp), warn = true, actionLabel = "Retry", onAction = actions.onRetryTags)
            }
            // tags on this serial first (a tag made since the list loaded is still shown), then the rest A to Z
            val rows = (on + all.orEmpty().filter { it.id !in onIds })
            rows.forEachIndexed { i, t ->
                if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(c.line))
                val isOn = t.id in onIds
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(role = Role.Checkbox) { if (!marks.saving) { haptics.toggle(!isOn); actions.onToggleTag(t.id, !isOn) } }
                        .semantics { toggleableState = if (isOn) ToggleableState.On else ToggleableState.Off }.padding(horizontal = 16.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Box(Modifier.size(14.dp).clip(CircleShape).background(Color(RtTagColors.argb(t.color))))
                    Text(t.name, style = LpType.Row, color = c.fg, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    if (isOn) LpIcon(LpIcons.Check, null, tint = if (c.isDark) c.onAccSoft else c.acc)
                }
            }
        }
        Spacer(Modifier.height(12.dp))
        NewTagRow(marks.saving) { name, color -> haptics.toggle(true); actions.onNewTag(name, color) }
    }
}

@Composable
private fun NewTagRow(saving: Boolean, onAdd: (String, String) -> Unit) {
    val c = Lp.colors
    var text by remember { mutableStateOf("") }
    var color by remember { mutableStateOf(RtTagColors.all.first().first) }
    val submit = { val t = text.trim(); if (t.isNotEmpty() && !saving) { onAdd(t, color); text = "" } }
    Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 56.dp).background(c.surf3, LpShapes.Pill).padding(start = 18.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            LpIcon(LpIcons.Plus, null, tint = c.soft)
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (text.isEmpty()) Text("New tag", style = LpType.Row, color = c.soft, maxLines = 1)
                BasicTextField(
                    value = text, onValueChange = { text = it.take(NAME_MAX) }, singleLine = true,
                    textStyle = LpType.Row.copy(color = c.fg), cursorBrush = SolidColor(c.acc),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { submit() }),
                    modifier = Modifier.fillMaxWidth().semantics { contentDescription = "New tag" },
                )
            }
            if (text.isNotBlank()) LpIconButton(LpIcons.Check, "Add tag", { submit() })
        }
        if (text.isNotBlank()) Row(Modifier.padding(start = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            RtTagColors.all.forEach { (name, argb) ->
                val sel = name == color
                Box(
                    Modifier.size(32.dp).clip(CircleShape).clickable(role = Role.RadioButton, onClickLabel = name) { color = name }
                        .semantics { selected = sel; contentDescription = name }
                        .let { if (sel) it.border(2.dp, Color(argb), CircleShape).padding(5.dp) else it.padding(5.dp) }
                        .clip(CircleShape).background(Color(argb)),
                )
            }
        }
    }
}
