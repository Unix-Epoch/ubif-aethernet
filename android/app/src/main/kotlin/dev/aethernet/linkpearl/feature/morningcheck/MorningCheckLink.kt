package dev.aethernet.linkpearl.feature.morningcheck

import dev.aethernet.linkpearl.feature.linkshell.LinkshellClient
import dev.aethernet.linkpearl.feature.linkshell.LsMessage
import dev.aethernet.linkpearl.feature.workorders.Note
import dev.aethernet.linkpearl.feature.workorders.NoteKind
import dev.aethernet.linkpearl.feature.workorders.Unsealed
import dev.aethernet.linkpearl.feature.linkshell.Parts
import dev.aethernet.linkpearl.core.data.boolOrNull
import dev.aethernet.linkpearl.core.data.str
import dev.aethernet.linkpearl.core.data.intOrNull
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

/** One open work order as the browser listed it. */
data class McRow(
    val wo: String, val statusId: Int, val bin: String, val nickname: String,
    val device: String, val issue: String, val customer: String, val program: String, val updatedAt: String,
    /** Portal's service outcome ("Incomplete" on a Ready for pickup order that wasn't finished), blank when none. */
    val outcome: String = "",
)

/** One work order's notes from the browser, newest first. [total]: Portal's count (more than [notes] when only the newest came). */
data class McNotes(val wo: String, val total: Int, val notes: List<Note>, val failed: Boolean = false)

/** A Portal status: its name, and the statuses the phone may move it to (the browser decides: proven calls only). */
data class McStatus(val id: Int, val name: String, val moves: List<Int>)

/** The browser's list for a check. [bins]: whether bin changes are on. */
data class McList(val run: String, val store: String, val rows: List<McRow>, val statuses: Map<Int, McStatus>, val bins: Boolean)

/** What Portal took for one change set. [failed]: field → Portal's message. [row]: the order after, when the browser could read it. */
data class McResult(val run: String, val cid: String, val wo: String, val ok: Boolean, val failed: List<Pair<String, String>>, val after: McAfter?)
data class McAfter(val statusId: Int, val bin: String, val nickname: String, val updatedAt: String)

/** One work order's changes; null = unchanged. */
data class McChange(val status: Int? = null, val bin: String? = null, val nickname: String? = null, val note: String? = null) {
    val empty get() = status == null && bin == null && nickname == null && note.isNullOrBlank()
}

/**
 * Morning check over Linkshell, the phone's half (the browser's is in src/68-morning-check.js, which lists the messages).
 * The browser acts only while its Morning check panel is open: a PC asks there first, a host link starts by itself.
 */
class MorningCheckLink(private val ls: LinkshellClient) {
    private val _list = MutableStateFlow<McList?>(null)
    val list: StateFlow<McList?> = _list.asStateFlow()
    private val _results = MutableSharedFlow<McResult>(extraBufferCapacity = 64)
    val results: SharedFlow<McResult> = _results.asSharedFlow()
    private val _ended = MutableSharedFlow<Pair<String, String>>(extraBufferCapacity = 8)
    /** (run, reason): "declined", "stopped", "failed", "store" (Portal isn't on the linked store). */
    val ended: SharedFlow<Pair<String, String>> = _ended.asSharedFlow()
    private val _notes = MutableSharedFlow<Pair<String, McNotes>>(extraBufferCapacity = 16)
    /** (run, notes) as the browser answers [askNotes]. */
    val notes: SharedFlow<Pair<String, McNotes>> = _notes.asSharedFlow()
    val state get() = ls.state
    /** The check in progress, kept here so leaving the screen doesn't lose it. */
    var saved: McSession? = null

    /** What part 0 carries besides its rows. */
    private class Head(val store: String, val bins: Boolean, val statuses: Map<Int, McStatus>)
    private val parts = Parts<McRow>()
    private var head: Head? = null

    init {
        ls.on("check.list", ::onList)
        ls.on("check.result") { m -> parseResult(m.body)?.let { _results.tryEmit(it) } }
        ls.on("check.notes") { m -> parseNotes(m.body)?.let { _notes.tryEmit(m.body.str("run") to it) } }
        ls.on("check.end") { m -> _ended.tryEmit(m.body.str("run") to m.body.str("reason").ifEmpty { "stopped" }) }
    }

    private fun onList(m: LsMessage) {
        val b = m.body
        val p = Parts.header(b) ?: return
        val run = p.run
        if (parts.add(p, parseRows(b["rows"]))) head = null
        if (p.part == 0) head = Head(b.str("store"), b.boolOrNull("bins") == true, parseStatuses(b["statuses"]))
        val h = head
        // A list from another store than this link's (Portal was switched on the PC): not shown, and the check ends.
        val linked = ls.state.value.link?.store
        if (h != null && linked != null && h.store != linked.toString()) {
            parts.clear(); head = null
            ls.send("check.end", buildJsonObject { put("run", run) })
            _ended.tryEmit(run to "store")
            return
        }
        val rows = parts.complete()
        if (rows != null && h != null) _list.value = McList(run, h.store, rows, h.statuses, h.bins)
    }

    fun start(run: String) {
        if (_list.value?.run != run) _list.value = null
        ls.send("check.start", buildJsonObject { put("run", run) })
        ls.wake()
    }
    fun set(run: String, cid: String, row: McRow, c: McChange) = ls.send("check.set", buildJsonObject {
        put("run", run); put("cid", cid); put("wo", row.wo); put("updatedAt", row.updatedAt)
        c.status?.let { put("status", it) }
        c.bin?.let { put("bin", it) }
        c.nickname?.let { put("nickname", it) }
        c.note?.takeIf { it.isNotBlank() }?.let { put("note", it.trim()) }
    })
    fun askNotes(run: String, wo: String) = ls.send("check.notes", buildJsonObject { put("run", run); put("wo", wo) })
    fun progress(run: String, done: Int, total: Int) = ls.send("check.progress", buildJsonObject { put("run", run); put("done", done); put("total", total) })
    fun end(run: String) { ls.send("check.end", buildJsonObject { put("run", run) }); if (_list.value?.run == run) _list.value = null }
    fun wake() = ls.wake()

    companion object {
        private fun JsonElement?.s() = (this as? JsonPrimitive)?.contentOrNull.orEmpty()
        private fun JsonElement?.i() = (this as? JsonPrimitive)?.intOrNull

        fun parseRows(e: JsonElement?): List<McRow> = (e as? JsonArray).orEmpty().mapNotNull { row ->
            val r = row as? JsonArray ?: return@mapNotNull null
            val wo = r.getOrNull(0).s().takeIf { it.matches(Regex("""\d{1,12}""")) } ?: return@mapNotNull null
            McRow(wo, r.getOrNull(1).i() ?: return@mapNotNull null, r.getOrNull(2).s(), r.getOrNull(3).s(), r.getOrNull(4).s(), r.getOrNull(5).s(),
                r.getOrNull(6).s(), r.getOrNull(7).s(), r.getOrNull(8).s(), r.getOrNull(9).s())
        }

        fun parseStatuses(e: JsonElement?): Map<Int, McStatus> = (e as? JsonArray).orEmpty().mapNotNull { row ->
            val r = row as? JsonArray ?: return@mapNotNull null
            val id = r.getOrNull(0).i() ?: return@mapNotNull null
            McStatus(id, r.getOrNull(1).s(), (r.getOrNull(2) as? JsonArray).orEmpty().mapNotNull { it.i() })
        }.associateBy { it.id }

        fun parseNotes(b: JsonObject): McNotes? {
            val wo = b.str("wo").takeIf { it.matches(Regex("""\d{1,12}""")) } ?: return null
            val list = (b["notes"] as? JsonArray).orEmpty().mapNotNull { e ->
                val r = e as? JsonArray ?: return@mapNotNull null
                val text = r.getOrNull(0).s().trim().ifEmpty { return@mapNotNull null }
                val kind = when (r.getOrNull(2).i()) { 1 -> NoteKind.Automatic; 2 -> NoteKind.Manual; else -> NoteKind.Unknown }
                Note(text, r.getOrNull(1).s().ifEmpty { null }, kind, null, r.getOrNull(3).s().ifEmpty { null })
            }
            return McNotes(wo, maxOf(b.intOrNull("total") ?: list.size, list.size), Unsealed.sortNewestFirst(list), b["error"] != null)
        }

        fun parseResult(b: JsonObject): McResult? {
            val after = (b["row"] as? JsonArray)?.let { r -> r.getOrNull(1).i()?.let { McAfter(it, r.getOrNull(2).s(), r.getOrNull(3).s(), r.getOrNull(4).s()) } }
            val failed = (b["failed"] as? JsonArray).orEmpty().mapNotNull { f -> (f as? JsonArray)?.let { it.getOrNull(0).s() to it.getOrNull(1).s() } }
            return McResult(b.str("run"), b.str("cid").ifEmpty { return null }, b.str("wo"), b.boolOrNull("ok") == true, failed, after)
        }
    }
}
