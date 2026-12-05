package dev.aethernet.linkpearl.feature.counts

import dev.aethernet.linkpearl.core.data.arr
import dev.aethernet.linkpearl.core.data.intOrNull
import dev.aethernet.linkpearl.core.data.str
import dev.aethernet.linkpearl.core.data.strOrNull
import dev.aethernet.linkpearl.feature.linkshell.LinkshellClient
import dev.aethernet.linkpearl.feature.linkshell.LsMessage
import dev.aethernet.linkpearl.feature.linkshell.Parts
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

/** One item of the count: every serial Portal expects, and which of them are counted (same order). [device]: read from the name by the browser, blank when it names none. */
data class CtItem(val itemId: String, val name: String, val group: String, val serials: List<String>, val counted: List<Boolean>, val device: String = "") {
    val missing get() = serials.filterIndexed { k, _ -> !counted.getOrElse(k) { false } }
    val countedCount get() = counted.count { it }
}

/** A scan Portal didn't match to an expected serial; [bucket]: unknownitem, invalidformat or duplicate. */
data class CtOdd(val serial: String, val bucket: String)

/** Lay of the Land as the browser last sent it (the count's page on the PC, "Scan with phone"). [v] grows with every update. */
data class CtLand(
    val run: String, val v: Int, val count: String, val store: String,
    val expected: Int, val scanned: Int, val missing: Int, val unexpected: Int,
    val items: List<CtItem>, val odd: List<CtOdd>,
) {
    /** The item a scanned [code] is an expected serial of, with the serial's place in it; null when it is none's. */
    fun find(code: String): Pair<CtItem, Int>? {
        for (item in items) { val k = item.serials.indexOfFirst { Counts.same(code, it) }; if (k >= 0) return item to k }
        return null
    }
}

enum class CtState(val wire: String) {
    Counted("counted"), Unexpected("unexpected"), Failed("failed");
    companion object { fun of(s: String?) = entries.firstOrNull { it.wire == s } ?: Failed }
}

/** The browser's answer to a scan: where Portal put it. [bucket] for an unexpected scan, [message] for a failure. */
data class CtResult(val run: String, val code: String, val state: CtState, val itemId: String?, val bucket: String?, val message: String?)

object Counts {
    private fun norm(s: String) = s.trim().uppercase()
    /** A scanned code and a serial of Portal's: the same, or one is the other with the item number in front (`<item>-<serial>`). */
    fun same(a: String, b: String): Boolean {
        val x = norm(a); val y = norm(b)
        return x.isNotEmpty() && y.isNotEmpty() && (x == y || x.endsWith("-$y") || y.endsWith("-$x"))
    }
    /** Retrace's label for a serial of [itemId]: the label itself when it already starts with the item number. */
    fun label(itemId: String?, serial: String): String {
        val s = serial.trim()
        return if (itemId.isNullOrBlank() || s.startsWith("$itemId-", ignoreCase = true)) s else "$itemId-$s"
    }
    /** Portal's buckets for scans it didn't match, in its words. */
    fun bucketName(bucket: String?) = when (bucket) {
        "unknownitem" -> "Not in stock for this store"
        "invalidformat" -> "Not a serial"
        "duplicate" -> "Scanned twice"
        else -> "Unexpected"
    }
}

/**
 * Inventory count scans over Linkshell, the phone's half (the browser's is in src/60-count-check.js, which lists the messages). Holds
 * Lay of the Land on offer (the Linkshell screen shows it with Join) and passes the browser's answers to the Count screen.
 */
class CountLink(private val ls: LinkshellClient) {
    private val _land = MutableStateFlow<CtLand?>(null)
    /** The browser's latest Lay of the Land, complete; null when there is none or the run ended. */
    val land: StateFlow<CtLand?> = _land.asStateFlow()
    private val _results = MutableSharedFlow<CtResult>(extraBufferCapacity = 256)
    val results: SharedFlow<CtResult> = _results.asSharedFlow()
    private val _ended = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val ended: SharedFlow<String> = _ended.asSharedFlow()
    val state get() = ls.state

    private var joining: CtLand? = null
    private val parts = Parts<CtItem>()
    private var head: CtLand? = null // the run, totals and odd scans, as part 0 gave them

    init {
        ls.on("counts.land", ::onLand)
        ls.on("counts.result") { m ->
            val b = m.body
            _results.tryEmit(CtResult(b.str("run"), b.str("code"), CtState.of(b.str("state")), b.strOrNull("itemId")?.takeIf { it.isNotBlank() },
                b.strOrNull("bucket")?.takeIf { it.isNotBlank() }, b.strOrNull("message")?.takeIf { it.isNotBlank() }))
        }
        ls.on("counts.end") { m ->
            val run = m.body.str("run")
            if (_land.value?.run == run) _land.value = null
            _ended.tryEmit(run)
        }
    }

    private fun onLand(m: LsMessage) {
        val b = m.body
        val p = Parts.header(b) ?: return
        val v = b.intOrNull("v") ?: return
        // An older update than the one shown is dropped; each update is its own list.
        _land.value?.let { if (it.run == p.run && it.v > v) return }
        val rows = b.arr("items").mapNotNull { row ->
            val r = row as? JsonArray ?: return@mapNotNull null
            fun s(k: Int) = (r.getOrNull(k) as? JsonPrimitive)?.contentOrNull.orEmpty()
            val serials = (r.getOrNull(3) as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
            val flags = s(4)
            CtItem(s(0), s(1), s(2), serials, serials.indices.map { flags.getOrNull(it) == '1' }, s(5))
        }
        parts.add(Parts.Header(p.run + "." + v, p.part, p.count), rows)
        if (p.part == 0) {
            val st = b.arr("stats").map { (it as? JsonPrimitive)?.intOrNull ?: 0 }
            val odd = b.arr("odd").mapNotNull { e -> (e as? JsonArray)?.let { a -> CtOdd((a.getOrNull(0) as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null, (a.getOrNull(1) as? JsonPrimitive)?.contentOrNull.orEmpty()) } }
            head = CtLand(p.run, v, b.str("count"), b.str("store"), st.getOrElse(0) { 0 }, st.getOrElse(1) { 0 }, st.getOrElse(2) { 0 }, st.getOrElse(3) { 0 }, emptyList(), odd)
        }
        val all = parts.complete() ?: return
        val h = head?.takeIf { it.run == p.run && it.v == v } ?: return
        _land.value = h.copy(items = all)
    }

    /** Join from the Linkshell screen: Count takes it once. */
    fun join(land: CtLand) { joining = land }
    fun takeJoin(): CtLand? = joining.also { joining = null }

    fun wake() = ls.wake()
    fun scan(run: String, code: String) = ls.send("counts.scan", buildJsonObject { put("run", run); put("code", code) })
    /** Ask the browser for Lay of the Land again. */
    fun rejoin(run: String) = ls.send("counts.join", buildJsonObject { put("run", run) })
}
