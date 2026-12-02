package dev.aethernet.linkpearl.feature.retrace

import dev.aethernet.linkpearl.core.data.ApiClient
import dev.aethernet.linkpearl.core.data.ApiResult
import dev.aethernet.linkpearl.core.data.decode
import dev.aethernet.linkpearl.feature.workorders.WoJson
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Retrace calls through [ApiClient] (`tracker-worker/MOBILE-API-retrace.md`): one store per request, plain data only, nothing cached.
 * A 404 from the tracker (a tracker that predates these routes, or an item or label it has not seen) is reported as a server failure so the
 * screens show their generic "Couldn't load" state.
 */
class RetraceRepository(private val api: ApiClient) {
    suspend fun items(store: Int, q: String?, after: String?, limit: Int = 25): ApiResult<RtItemsResponse> {
        val params = buildMap {
            put("store", store.toString()); put("limit", limit.toString())
            if (!q.isNullOrBlank()) put("q", q)
            if (after != null) put("after", after)
        }
        return decode(api.get("$BASE/items", params), RtItemsResponse.serializer())
    }

    suspend fun item(store: Int, item: String): ApiResult<RtItemResponse> =
        decode(api.get("$BASE/item/$store/${enc(item)}", emptyMap()), RtItemResponse.serializer())

    suspend fun label(store: Int, label: String): ApiResult<RtLabelResponse> =
        decode(api.get("$BASE/label/$store/${enc(label)}", emptyMap()), RtLabelResponse.serializer())

    suspend fun pos(store: Int, after: String?, limit: Int = 25): ApiResult<RtPosResponse> {
        val params = buildMap { put("store", store.toString()); put("limit", limit.toString()); if (after != null) put("after", after) }
        return decode(api.get("$BASE/pos", params), RtPosResponse.serializer())
    }

    /** The tag list (every store's), with how many of [store]'s serials carry each. */
    suspend fun tags(store: Int): ApiResult<RtTagsResponse> = decode(api.get("$BASE/tags", mapOf("store" to store.toString())), RtTagsResponse.serializer())

    /** Makes a tag (a name already listed answers that tag). */
    suspend fun newTag(store: Int, name: String, color: String): ApiResult<RtNewTagResponse> =
        decode(api.post("$BASE/tags", buildJsonObject { put("store", store); put("name", name); put("color", color) }), RtNewTagResponse.serializer())

    suspend fun setTags(store: Int, label: String, on: List<Int>, off: List<Int>): ApiResult<RtMarksResponse> =
        decode(api.post("$BASE/label/$store/${enc(label)}/tags", buildJsonObject {
            put("add", buildJsonArray { on.forEach { add(JsonPrimitive(it)) } }); put("remove", buildJsonArray { off.forEach { add(JsonPrimitive(it)) } })
        }), RtMarksResponse.serializer())

    suspend fun addNote(store: Int, label: String, text: String): ApiResult<RtMarksResponse> =
        decode(api.post("$BASE/label/$store/${enc(label)}/notes", buildJsonObject { put("text", text) }), RtMarksResponse.serializer())

    private fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    private fun <T> decode(r: ApiResult<JsonElement>, s: DeserializationStrategy<T>): ApiResult<T> = r.decode(s, WoJson, notFoundAsServer = true)

    companion object {
        const val BASE = "/v1/agents/m/retrace"
    }
}
