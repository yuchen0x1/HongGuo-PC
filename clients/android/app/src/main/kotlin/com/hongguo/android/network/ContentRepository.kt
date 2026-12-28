package com.hongguo.android.network

import com.hongguo.core.Episode
import com.hongguo.core.Series
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.MalformedURLException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.URLEncoder

/**
 * 内容仓库接口：只暴露 HongGuo 服务端 HTTP API（CONTRACTS.md §5）的最小只读能力。
 * 业务规则（排序/合并/续播/连播）不放在这里，统一走 :core 模块。
 */
interface ContentRepository {
    fun health(): ApiResult<HealthInfo>
    fun search(query: String, page: Int = 1): ApiResult<SearchPage>
    fun series(seriesId: String): ApiResult<SeriesDetail>
    fun play(seriesId: String, vid: String, quality: String = "auto"): ApiResult<PlayInfo>
}

/** 统一结果：成功携带数据，失败携带错误码与中文消息（不携带 URL/查询串，避免签名地址泄漏）。 */
sealed interface ApiResult<out T> {
    data class Success<T>(val data: T) : ApiResult<T>
    data class Failure(val code: String, val message: String, val retryable: Boolean = false) : ApiResult<Nothing>
}

data class HealthInfo(
    val status: String,
    val name: String,
    val version: String,
    val coreProtocol: String,
    val syncProtocol: String,
)

data class SearchPage(
    val items: List<Series>,
    val page: Int,
    val hasMore: Boolean,
)

data class SeriesDetail(
    val series: Series,
    val episodes: List<Episode>,
)

data class PlaySource(
    val url: String,
    val type: String,
    val quality: String,
    val label: String,
)

data class PlayInfo(
    val seriesId: String,
    val vid: String,
    val sources: List<PlaySource>,
    val expiresAt: Long?,
)

/**
 * 基于 HttpURLConnection + org.json 的简单实现。
 *
 * 约定：
 * - baseUrl 来自 BuildConfig.HONGGUO_API_BASE（`-PhongguoApiBase=...` 覆盖），默认占位域名不可解析；
 * - 只接受 HTTPS；明文 HTTP 直接返回失败（与 Manifest usesCleartextTraffic=false 一致）；
 * - 服务端响应为 AppResult 信封 `{ ok, data }` / `{ ok:false, error:{ code, message, retryable } }`；
 * - 异常与错误日志不输出完整 URL / 查询串；播放地址仅交给播放器，不写入日志或本机存储；
 * - 本类为阻塞式调用，调用方需在 IO 线程执行（参见 MainActivity 的 withContext(Dispatchers.IO)）。
 */
class HttpContentRepository(
    baseUrl: String,
    private val timeoutMs: Int = 8_000,
) : ContentRepository {

    private val normalizedBase: String = baseUrl.trim().trimEnd('/')

    override fun health(): ApiResult<HealthInfo> {
        val data = when (val result = getData("/api/health")) {
            is ApiResult.Success -> result.data
            is ApiResult.Failure -> return result
        }
        val protocol = data.optJSONObject("protocol")
        return ApiResult.Success(
            HealthInfo(
                status = data.optString("status", ""),
                name = data.optString("name", "hongguo-server"),
                version = data.optString("version", ""),
                coreProtocol = protocol?.optString("core", "") ?: "",
                syncProtocol = protocol?.optString("sync", "") ?: "",
            ),
        )
    }

    override fun search(query: String, page: Int): ApiResult<SearchPage> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) {
            return ApiResult.Success(SearchPage(items = emptyList(), page = 1, hasMore = false))
        }
        val safePage = page.coerceAtLeast(1)
        val data = when (val result = getData("/api/search?q=${encodeQuery(trimmed)}&page=$safePage")) {
            is ApiResult.Success -> result.data
            is ApiResult.Failure -> return result
        }
        val items = parseSeriesArray(data.optJSONArray("items"))
        return ApiResult.Success(
            SearchPage(
                items = items,
                page = data.optInt("page", safePage),
                hasMore = data.optBoolean("hasMore", false),
            ),
        )
    }

    override fun series(seriesId: String): ApiResult<SeriesDetail> {
        if (seriesId.isBlank()) return ApiResult.Failure("VALIDATION_ERROR", "剧集 ID 为空", retryable = false)
        val data = when (val result = getData("/api/series/${encodeQuery(seriesId)}")) {
            is ApiResult.Success -> result.data
            is ApiResult.Failure -> return result
        }
        val series = data.optJSONObject("series")?.let { parseSeries(it) }
            ?: return ApiResult.Failure("INVALID_RESPONSE", "服务端未返回有效的剧集信息", retryable = false)
        val episodes = parseEpisodeArray(data.optJSONArray("episodes"), series.seriesId)
        return ApiResult.Success(SeriesDetail(series = series, episodes = episodes))
    }

    override fun play(seriesId: String, vid: String, quality: String): ApiResult<PlayInfo> {
        if (seriesId.isBlank() || vid.isBlank()) {
            return ApiResult.Failure("VALIDATION_ERROR", "缺少剧集或分集参数", retryable = false)
        }
        val safeQuality = quality.ifBlank { "auto" }
        val path = "/api/series/${encodeQuery(seriesId)}/play?vid=${encodeQuery(vid)}&quality=${encodeQuery(safeQuality)}"
        val data = when (val result = getData(path)) {
            is ApiResult.Success -> result.data
            is ApiResult.Failure -> return result
        }
        val rawSources = data.optJSONArray("sources")
        val sources = ArrayList<PlaySource>()
        if (rawSources != null) {
            for (index in 0 until rawSources.length()) {
                val item = rawSources.optJSONObject(index) ?: continue
                val url = item.optString("url", "")
                if (url.isBlank()) continue
                sources.add(
                    PlaySource(
                        url = url,
                        type = item.optString("type", "other"),
                        quality = item.optString("quality", safeQuality),
                        label = item.optString("label", ""),
                    ),
                )
            }
        }
        if (sources.isEmpty()) {
            return ApiResult.Failure("QUALITY_UNAVAILABLE", "服务端未返回可用播放地址", retryable = false)
        }
        val expiresAt = if (data.has("expiresAt") && !data.isNull("expiresAt")) data.optLong("expiresAt", 0L) else null
        return ApiResult.Success(
            PlayInfo(
                seriesId = data.optString("seriesId", seriesId),
                vid = data.optString("vid", vid),
                sources = sources,
                expiresAt = expiresAt,
            ),
        )
    }

    // ---------- HTTP ----------

    private fun getData(path: String): ApiResult<JSONObject> {
        if (!normalizedBase.startsWith("https://")) {
            return ApiResult.Failure("VALIDATION_ERROR", "服务端地址必须是 HTTPS（未配置有效地址）", retryable = false)
        }
        var connection: HttpURLConnection? = null
        try {
            val url = URL(normalizedBase + path)
            connection = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = false
                setRequestProperty("Accept", "application/json")
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            val json = try {
                JSONObject(body)
            } catch (_: Exception) {
                return ApiResult.Failure(
                    code = if (status >= 500) "UPSTREAM_ERROR" else "INVALID_RESPONSE",
                    message = "服务端返回了无法解析的响应（HTTP $status）",
                    retryable = status >= 500 || status == 429,
                )
            }
            if (json.optBoolean("ok", false)) {
                val data = json.optJSONObject("data")
                return if (data != null) {
                    ApiResult.Success(data)
                } else {
                    ApiResult.Failure("INVALID_RESPONSE", "服务端响应缺少 data 字段", retryable = false)
                }
            }
            val error = json.optJSONObject("error")
            val code = error?.optString("code")?.takeIf { it.isNotBlank() }
                ?: if (status == 401) "AUTH_REQUIRED" else if (status == 404) "NOT_FOUND" else "HTTP_$status"
            val message = error?.optString("message")?.takeIf { it.isNotBlank() } ?: "服务端拒绝了请求（HTTP $status）"
            val retryable = error?.optBoolean("retryable", false) ?: (status >= 500 || status == 429)
            return ApiResult.Failure(code, message, retryable)
        } catch (_: SocketTimeoutException) {
            return ApiResult.Failure("TIMEOUT", "请求服务端超时，请检查网络后重试", retryable = true)
        } catch (_: MalformedURLException) {
            return ApiResult.Failure("VALIDATION_ERROR", "服务端地址格式无效", retryable = false)
        } catch (_: IOException) {
            return ApiResult.Failure("NETWORK_ERROR", "无法连接服务端，请检查网络与地址配置", retryable = true)
        } catch (_: SecurityException) {
            return ApiResult.Failure("PERMISSION_DENIED", "系统拒绝了网络访问", retryable = false)
        } finally {
            connection?.disconnect()
        }
    }

    // ---------- JSON 解析（未知字段忽略；ID 一律字符串） ----------

    private fun encodeQuery(value: String): String = URLEncoder.encode(value, "UTF-8")

    private fun parseSeriesArray(array: org.json.JSONArray?): List<Series> {
        if (array == null) return emptyList()
        val items = ArrayList<Series>()
        for (index in 0 until array.length()) {
            val obj = array.optJSONObject(index) ?: continue
            parseSeries(obj)?.let { items.add(it) }
        }
        return items
    }

    private fun parseSeries(obj: JSONObject): Series? {
        val seriesId = obj.optString("seriesId", "")
        if (seriesId.isBlank()) return null
        val sourceIds = ArrayList<String>()
        obj.optJSONArray("sourceIds")?.let { array ->
            for (index in 0 until array.length()) {
                val id = array.optString(index, "")
                if (id.isNotBlank()) sourceIds.add(id)
            }
        }
        return Series(
            seriesId = seriesId,
            title = obj.optString("title", ""),
            coverUrl = obj.optString("coverUrl", ""),
            summary = obj.optString("summary", ""),
            totalEpisodes = obj.optInt("totalEpisodes", 0).coerceAtLeast(0),
            sourceIds = sourceIds,
            updatedAt = obj.optLong("updatedAt", 0L).coerceAtLeast(0L),
        )
    }

    private fun parseEpisodeArray(array: org.json.JSONArray?, seriesId: String): List<Episode> {
        if (array == null) return emptyList()
        val items = ArrayList<Episode>()
        for (index in 0 until array.length()) {
            val obj = array.optJSONObject(index) ?: continue
            val vid = obj.optString("vid", "")
            if (vid.isBlank()) continue
            items.add(
                Episode(
                    seriesId = obj.optString("seriesId", seriesId).ifBlank { seriesId },
                    vid = vid,
                    vidIndex = obj.optInt("vidIndex", index + 1),
                    title = obj.optString("title", ""),
                    durationSec = obj.optDouble("durationSec", 0.0).let { if (it.isFinite()) it else 0.0 },
                    access = obj.optString("access", ""),
                    sourceId = obj.optString("sourceId", ""),
                ),
            )
        }
        return items
    }
}
