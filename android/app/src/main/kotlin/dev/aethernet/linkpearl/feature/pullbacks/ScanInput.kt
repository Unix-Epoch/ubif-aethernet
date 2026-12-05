package dev.aethernet.linkpearl.feature.pullbacks

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.aethernet.linkpearl.core.design.Lp
import dev.aethernet.linkpearl.core.design.LpIconButton
import dev.aethernet.linkpearl.core.design.LpIcons
import dev.aethernet.linkpearl.core.design.LpShapes
import dev.aethernet.linkpearl.core.design.LpType
import dev.aethernet.linkpearl.core.design.glass

/** The camera card's height on every scanning screen. */
internal val CAMERA_HEIGHT = 180.dp

/**
 * Every scanning screen's input: the camera card ([camera], null = typing only) with a keyboard button at its bottom left; typing swaps
 * it for the scan field, whose camera button brings the camera back. Snap's shutter, where a screen has it, is the camera's own.
 */
@Composable
internal fun ScanInput(
    typing: Boolean,
    onTyping: (Boolean) -> Unit,
    resetKey: Any,
    onScan: (String) -> Unit,
    placeholder: String,
    camera: (@Composable () -> Unit)?,
    cameraHeight: Dp = CAMERA_HEIGHT,
) {
    if (camera != null && !typing) {
        Box(Modifier.fillMaxWidth().height(cameraHeight).clip(LpShapes.Card)) {
            camera()
            LpIconButton(LpIcons.Keyboard, "Type", { onTyping(true) },
                Modifier.align(Alignment.BottomStart).padding(8.dp).background(Color(0x990C0620), CircleShape))
        }
    } else {
        ScanField(resetKey, onScan, placeholder, trailing = camera?.let { { LpIconButton(LpIcons.Camera, "Camera", { onTyping(false) }) } })
    }
}

/**
 * The top bar's progress chip on every run screen: [badge] (the PC, or the store when there is no PC), then [text] (done / total).
 */
@Composable
internal fun ProgressChip(text: String, badge: (@Composable () -> Unit)? = null) {
    Row(
        Modifier.glass().padding(start = if (badge != null) 6.dp else 12.dp, end = 12.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        badge?.invoke()
        Text(text, style = LpType.Chip, color = Lp.colors.fg, maxLines = 1)
    }
}
