package dev.aethernet.linkpearl.feature.pullbacks

import android.graphics.Bitmap
import android.graphics.Rect
import androidx.camera.core.ImageProxy
import androidx.compose.ui.unit.IntSize
import com.google.mlkit.vision.barcode.common.Barcode
import dev.aethernet.linkpearl.feature.scanner.ScanArea
import zxingcpp.BarcodeReader
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * zxing-cpp, next to ML Kit, for serial labels: it reads long, dense Code 128 labels (721265-0000001600 on parts boxes) that ML Kit's
 * bundled model misses, even in a full photo. Null-safe: when the native library can't load, it reads nothing and ML Kit carries on.
 */
internal class SerialReader(formats: List<Int>) {
    private val reader: BarcodeReader? = runCatching {
        BarcodeReader(BarcodeReader.Options(formats = formats.mapNotNull(::zx).toSet(), tryHarder = true, tryRotate = true))
    }.getOrNull()

    /**
     * The codes in a live frame's band: the scanning area's height, the frame's whole width (a long label can run past the area's sides),
     * as the viewfinder of [view] size shows the frame (FILL_CENTER).
     */
    fun band(image: ImageProxy, view: IntSize, area: ScanArea): List<String> {
        val r = reader ?: return emptyList()
        if (view.width == 0 || view.height == 0) return emptyList()
        val crop = bandRect(image.width, image.height, image.imageInfo.rotationDegrees, view, area)
        val was = image.cropRect
        image.setCropRect(crop)
        return try { r.read(image).mapNotNull { it.text?.trim()?.takeIf(String::isNotEmpty) }.distinct() } finally { image.setCropRect(was) }
    }

    /** Every code in an upright photo, with where it is (pixels). */
    fun photo(bitmap: Bitmap): List<Pair<String, Rect>> {
        val r = reader ?: return emptyList()
        return r.read(bitmap).mapNotNull { res ->
            val v = res.text?.trim()?.takeIf(String::isNotEmpty) ?: return@mapNotNull null
            val p = res.position
            val xs = listOf(p.topLeft.x, p.topRight.x, p.bottomRight.x, p.bottomLeft.x)
            val ys = listOf(p.topLeft.y, p.topRight.y, p.bottomRight.y, p.bottomLeft.y)
            // A 1D code's position can be a thin line: give it some height.
            val pad = max(8, (xs.max() - xs.min()) / 12)
            v to Rect(xs.min(), ys.min() - pad, xs.max(), ys.max() + pad)
        }
    }

    companion object {
        private fun zx(f: Int): BarcodeReader.Format? = when (f) {
            Barcode.FORMAT_CODE_128 -> BarcodeReader.Format.CODE_128
            Barcode.FORMAT_CODE_39 -> BarcodeReader.Format.CODE_39
            Barcode.FORMAT_CODE_93 -> BarcodeReader.Format.CODE_93
            Barcode.FORMAT_QR_CODE -> BarcodeReader.Format.QR_CODE
            else -> null
        }

        /**
         * The band in the sensor's frame ([w] x [h], turned [rotation] degrees clockwise to upright): the viewfinder shows the upright frame
         * scaled to fill [view] and centred, so the area's top and bottom map to upright rows; the band is those rows (plus a margin), full width.
         */
        fun bandRect(w: Int, h: Int, rotation: Int, view: IntSize, area: ScanArea): Rect {
            val side = rotation == 90 || rotation == 270
            val uw = if (side) h else w; val uh = if (side) w else h
            val s = max(view.width.toFloat() / uw, view.height.toFloat() / uh)
            val shownH = view.height / s
            val top0 = (uh - shownH) / 2
            val margin = (area.bottom - area.top) * shownH * 0.15f
            val y0 = (top0 + area.top * shownH - margin).roundToInt().coerceIn(0, uh - 1)
            val y1 = (top0 + area.bottom * shownH + margin).roundToInt().coerceIn(y0 + 1, uh)
            return when (rotation) {
                90 -> Rect(y0, 0, y1, h)
                270 -> Rect(w - y1, 0, w - y0, h)
                180 -> Rect(0, h - y1, w, h - y0)
                else -> Rect(0, y0, w, y1)
            }.let { Rect(max(0, it.left), max(0, it.top), min(w, it.right), min(h, it.bottom)) }
        }
    }
}
