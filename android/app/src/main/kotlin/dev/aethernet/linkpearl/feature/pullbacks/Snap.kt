package dev.aethernet.linkpearl.feature.pullbacks

import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.RectF
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.google.mlkit.vision.barcode.common.Barcode
import dev.aethernet.linkpearl.core.design.Lp
import dev.aethernet.linkpearl.core.design.LpChip
import dev.aethernet.linkpearl.core.design.Tone
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** A code read from a Snap photo; [box] is where it is, as fractions of the photo (0..1). */
data class SnapCode(val code: String, val box: RectF)

/** A Snap: the photo (scaled down for showing; null when the camera failed) and every code read in it, once each. */
class Snap(val photo: ImageBitmap?, val codes: List<SnapCode>) {
    val values get() = codes.map { it.code }

    companion object {
        /** The longest side of the photo kept for showing (the codes are read from the full photo). */
        private const val SHOWN = 1600

        /** A captured frame, turned upright by [rotation], with the codes ML Kit read in it. */
        fun of(raw: Bitmap, rotation: Int, found: (Bitmap) -> List<Barcode>): Snap {
            val upright = if (rotation == 0) raw else Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, Matrix().apply { postRotate(rotation.toFloat()) }, true)
            val w = upright.width.toFloat(); val h = upright.height.toFloat()
            val codes = found(upright).mapNotNull { b ->
                val v = b.rawValue?.trim()?.takeIf(String::isNotEmpty) ?: return@mapNotNull null
                val r = b.boundingBox ?: return@mapNotNull null
                SnapCode(v, RectF(r.left / w, r.top / h, r.right / w, r.bottom / h))
            }.distinctBy { Pullbacks.norm(it.code) }
            val k = SHOWN / max(w, h)
            val shown = if (k >= 1f) upright else Bitmap.createScaledBitmap(upright, (w * k).roundToInt(), (h * k).roundToInt(), true)
            return Snap(shown.asImageBitmap(), codes)
        }
    }
}

/** How a code's box is drawn on the photo: done, not taken, or neither (dashed). */
enum class SnapLook { Good, Bad, Other }

/** The Snap photo, fitted, with a box around each code it read in the colour [look] gives it. */
@Composable
fun SnapPhoto(snap: Snap, look: (String) -> SnapLook, modifier: Modifier = Modifier) {
    val c = Lp.colors
    val photo = snap.photo ?: return
    Box(modifier.background(c.surf3).semantics { contentDescription = "Snap photo" }) {
        Canvas(Modifier.fillMaxSize()) {
            val k = min(size.width / photo.width, size.height / photo.height)
            val pw = photo.width * k; val ph = photo.height * k
            val x0 = (size.width - pw) / 2; val y0 = (size.height - ph) / 2
            drawImage(photo, dstOffset = IntOffset(x0.roundToInt(), y0.roundToInt()), dstSize = IntSize(pw.roundToInt(), ph.roundToInt()))
            val pad = 4.dp.toPx()
            val stroke = 2.5.dp.toPx()
            for (code in snap.codes) {
                val l = look(code.code)
                val color = when (l) { SnapLook.Good -> c.good; SnapLook.Bad -> c.bad; SnapLook.Other -> c.soft }
                val r = code.box
                drawRoundRect(
                    color,
                    topLeft = Offset(x0 + r.left * pw - pad, y0 + r.top * ph - pad),
                    size = Size(r.width() * pw + 2 * pad, r.height() * ph + 2 * pad),
                    cornerRadius = CornerRadius(6.dp.toPx()),
                    style = Stroke(stroke, pathEffect = if (l == SnapLook.Other) PathEffect.dashPathEffect(floatArrayOf(8.dp.toPx(), 5.dp.toPx())) else null),
                )
            }
        }
    }
}

/** What a screen hands its camera for Snap: where the photo goes, and whether to take one as soon as the camera is open. */
class CameraSnap(val onSnap: (Snap) -> Unit, val now: Boolean)

/** Under the Snap photo: how many codes were marked and how many weren't taken; a line when the photo failed or read nothing. */
@Composable
fun SnapSummary(snap: Snap, look: (String) -> SnapLook, good: String = "marked", other: String = "not on the list", bad: String = "unexpected") {
    if (snap.photo == null) return Message("Snap failed", null, bad = true)
    if (snap.codes.isEmpty()) return Message("No serials found", null)
    val n = snap.codes.groupingBy { look(it.code) }.eachCount()
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        n[SnapLook.Good]?.let { LpChip("$it $good", tone = Tone.Good) }
        n[SnapLook.Bad]?.let { LpChip("$it $bad", tone = Tone.Bad) }
        n[SnapLook.Other]?.let { LpChip("$it $other", tone = Tone.Accent) }
    }
}
