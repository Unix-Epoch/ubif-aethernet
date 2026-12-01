package dev.aethernet.linkpearl.feature.counts

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** A code scanned on this phone: Sending until the browser answers, then where Portal put it. [note]: Portal's bucket or the failure. */
data class CtScan(val code: String, val state: CtScanState, val itemId: String? = null, val note: String? = null)
enum class CtScanState { Sending, Counted, Unexpected, Failed }

/** The item a scan belongs to ("set"): its serials, with [current] the one just scanned. */
data class CtSet(val item: CtItem, val current: Int)

sealed interface CtUi {
    /** No count from the PC (opened without Join, or the PC stopped it). */
    data class None(val stopped: Boolean = false) : CtUi
    /** [scans]: newest first. [pc]: the browser is connected. [set]: the item of the last scan that is an expected serial. [land]: Lay of the Land shown. */
    data class Scanning(val land: CtLand, val scans: List<CtScan>, val pc: Boolean, val set: CtSet? = null, val showLand: Boolean = false) : CtUi {
        val sending get() = scans.count { it.state == CtScanState.Sending }
        val counted get() = scans.count { it.state == CtScanState.Counted }
    }
}

class CountViewModel(private val link: CountLink) : ViewModel() {
    private val _state = MutableStateFlow<CtUi>(CtUi.None())
    val state: StateFlow<CtUi> = _state.asStateFlow()

    init {
        link.wake()
        (link.takeJoin() ?: link.land.value)?.let { _state.value = CtUi.Scanning(it, emptyList(), link.state.value.peer) }
        viewModelScope.launch { link.state.collect { s -> scanning { it.copy(pc = s.peer) } } }
        viewModelScope.launch { link.land.collect { l -> if (l != null) scanning { if (it.land.run == l.run && l.v >= it.land.v) withLand(it, l) else it } } }
        viewModelScope.launch { link.ended.collect { run -> if ((_state.value as? CtUi.Scanning)?.land?.run == run) _state.value = CtUi.None(stopped = true) } }
        viewModelScope.launch {
            link.results.collect { r ->
                scanning { s ->
                    if (s.land.run != r.run) return@scanning s
                    val st = when (r.state) { CtState.Counted -> CtScanState.Counted; CtState.Unexpected -> CtScanState.Unexpected; CtState.Failed -> CtScanState.Failed }
                    val note = if (st == CtScanState.Unexpected) Counts.bucketName(r.bucket) else r.message
                    val hit = s.scans.indexOfFirst { it.code.equals(r.code, true) }
                    val scan = CtScan(r.code, st, r.itemId ?: s.land.find(r.code)?.first?.itemId, note)
                    val scans = if (hit < 0) listOf(scan) + s.scans else s.scans.mapIndexed { k, it -> if (k == hit) scan else it }
                    // Counted: shown counted here at once, before the browser's next Lay of the Land.
                    val land = if (st == CtScanState.Counted) markCounted(s.land, r.code) else s.land
                    withLand(s.copy(scans = scans), land)
                }
            }
        }
    }

    private inline fun scanning(f: (CtUi.Scanning) -> CtUi.Scanning) = _state.update { (it as? CtUi.Scanning)?.let(f) ?: it }

    private fun markCounted(land: CtLand, code: String): CtLand {
        val (item, k) = land.find(code) ?: return land
        if (item.counted.getOrElse(k) { true }) return land
        return land.copy(items = land.items.map { if (it.itemId == item.itemId) it.copy(counted = it.counted.mapIndexed { j, c -> c || j == k }) else it })
    }

    /** A new Lay of the Land, with the set kept on its item. */
    private fun withLand(s: CtUi.Scanning, land: CtLand): CtUi.Scanning {
        val set = s.set?.let { old -> land.items.firstOrNull { it.itemId == old.item.itemId }?.let { CtSet(it, old.current) } }
        return s.copy(land = land, set = set)
    }

    /** A code from the camera or typed. Its set shows at once; a code already sent (and not failed), or an expected serial already counted, is not sent again. */
    fun onCode(raw: String) {
        val s = _state.value as? CtUi.Scanning ?: return
        val code = raw.trim()
        if (code.isEmpty() || code.length > 80) return
        val found = s.land.find(code)
        val set = found?.let { (item, k) -> CtSet(item, k) } ?: s.set
        val prev = s.scans.firstOrNull { it.code.equals(code, true) }
        val already = found != null && found.first.counted.getOrElse(found.second) { false }
        if ((prev != null && prev.state != CtScanState.Failed) || already) { _state.value = s.copy(set = set); return }
        _state.value = s.copy(set = set, scans = listOf(CtScan(code, CtScanState.Sending, found?.first?.itemId)) + s.scans.filterNot { it.code.equals(code, true) })
        link.scan(s.land.run, code)
    }

    fun showLand(on: Boolean) = scanning { it.copy(showLand = on) }
}
