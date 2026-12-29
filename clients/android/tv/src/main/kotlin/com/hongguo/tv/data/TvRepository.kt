package com.hongguo.tv.data

import com.hongguo.core.Episode
import com.hongguo.core.Series
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.net.URLEncoder

/** 电视端最小结果类型（不携带 URL/查询串，避免签名地址进入界面或日志）。 */
sealed interface TvResult<out T> {
    data class Ok<T>(val data: T) : TvResult<T>
    data class Err(val code: String, val message: String) : TvResult<Nothing>
}

data class TvHomeSection(val id: String, val title: String, val items: List<Series>)

data class TvSeriesDetail(val series: Series, val episodes: List<Episode>)

data class TvPlayInfo(val seriesId: String, val vid: String, val sources: List<String>)

/**
 * 电视端只读 HTTP 仓库（HttpURLConnection + org.json），访问 HongGuo 服务端 `/api/...`：
 * `/api/health`、`/api/catalog/home`、`/api/search`、`/api/series/{id}`、`/api/series/{id}/play`。
 *
 * 仅接受 HTTPS；播放地址只交给播放器，不写日志。阻塞调用，需在 IO 线程执行。
 * 说明：与手机模块 network/ContentRepository.kt 解析逻辑相近但独立（两个 application 模块不互相依赖），
 * 后续可抽到共享 Android library 模块，待真实构建验证后处理。
 */
class TvRepository(
    baseUrl: String,
    private val timeoutMs: Int = 8_000,
) {
    private val normalizedBase: String = baseUrl.trim().trimEnd('/')

    fun health(): TvResult<String> {
        val data = when (val result = getData("/api/health")) {
            is TvResult.Ok -> result.data
            is TvResult.Err -> return result
        }
        val name = data.optString("name", "hongguo-server")
        val version = data.optString("version", "")
        return TvResult.Ok("$name $version".trim())
    }

    fun homeSections(): TvResult<List<TvHomeSection>> {
        val data = when (val result = getData("/api/catalog/home")) {
            is TvResult.Ok -> result.data
            is TvResult.Err -> return result
        }
        val sections = ArrayList<TvHomeSection>()
        val array = data.optJSONArray("sections")
        if (array != null) {
            for (index in 0 until array.length()) {
                val obj = array.optJSONObject(index) ?: continue
                val id = obj.optString("id", "section-$index")
                val title = obj.optString("title", "")
                val items = parseSeriesArray(obj.optJSONArray("items"))
                if (items.isNotEmpty()) sections.add(TvHomeSection(id = id, title = title, items = items))
            }
        }
        return TvResult.Ok(sections)
    }

    fun search(query: String): TvResult<List<Series>> {
        val keyword = query.trim()
        if (keyword.isEmpty()) return TvResult.Ok(emptyList())
        val data = when (val result = getData("/api/search?q=${encode(keyword)}&page=1")) {
            is TvResult.Ok -> result.data
            is TvResult.Err -> return result
        }
        return TvResult.Ok(parseSeriesArray(data.optJSONArray("items")))
    }

    fun series(seriesId: String): TvResult<TvSeriesDetail> {
        if (seriesId.isBlank()) return TvResult.Err("VALIDATION_ERROR", "剧集 ID 为空")
        val data = when (val result = getData("/api/series/${encode(seriesId)}")) {
            is TvResult.Ok -> result.data
            is TvResult.Err -> return result
        }
        val series = data.optJSONObject("series")?.let { parseSeries(it) }
            ?: return TvResult.Err("INVALID_RESPONSE", "服务端未返回有效的剧集信息")
        val episodes = parseEpisodeArray(data.optJSONArray("episodes"), series.seriesId)
        return TvResult.Ok(TvSeriesDetail(series = series, episodes = episodes))
    }

    fun play(seriesId: String, vid: String, quality: String = "auto"): TvResult<TvPlayInfo> {
        if (seriesId.isBlank() || vid.isBlank()) return TvResult.Err("VALIDATION_ERROR", "缺少剧集或分集参数")
        val path = "/api/series/${encode(seriesId)}/play?vid=${encode(vid)}&quality=${encode(quality.ifBlank { "auto" })}"
        val data = when (val result = getData(path)) {
            is TvResult.Ok -> result.data
            is TvResult.Err -> return result
        }
        val sources = ArrayList<String>()
        data.optJSONArray("sources")?.let { array ->
            for (index in 0 until array.length()) {
                val url = array.optJSONObject(index)?.optString("url", "") ?: ""
                if (url.isNotBlank()) sources.add(url)
            }
        }
        if (sources.isEmpty()) return TvResult.Err("QUALITY_UNAVAILABLE", "服务端未返回可用播放地址")
        return TvResult.Ok(TvPlayInfo(seriesId = seriesId, vid = vid, sources = sources))
    }

    private fun getData(path: String): TvResult<JSONObject> {
        if (!normalizedBase.startsWith("https://")) {
            return TvResult.Err("VALIDATION_ERROR", "服务端地址必须是 HTTPS（未配置有效地址）")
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
                return TvResult.Err(if (status >= 500) "UPSTREAM_ERROR" else "INVALID_RESPONSE", "服务端返回了无法解析的响应（HTTP $status）")
            }
            if (json.optBoolean("ok", false)) {
                val data = json.optJSONObject("data")
                return if (data != null) TvResult.Ok(data) else TvResult.Err("INVALID_RESPONSE", "服务端响应缺少 data 字段")
            }
            val error = json.optJSONObject("error")
            val code = error?.optString("code")?.takeIf { it.isNotBlank() } ?: "HTTP_$status"
            val message = error?.optString("message")?.takeIf { it.isNotBlank() } ?: "服务端拒绝了请求（HTTP $status）"
            return TvResult.Err(code, message)
        } catch (_: SocketTimeoutException) {
            return TvResult.Err("TIMEOUT", "请求服务端超时，请检查网络后重试")
        } catch (_: IOException) {
            return TvResult.Err("NETWORK_ERROR", "无法连接服务端，请检查网络与地址配置")
        } catch (_: IllegalArgumentException) {
            return TvResult.Err("VALIDATION_ERROR", "服务端地址格式无效")
        } finally {
            connection?.disconnect()
        }
    }

    private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8")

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
        return Series(
            seriesId = seriesId,
            title = obj.optString("title", ""),
            coverUrl = obj.optString("coverUrl", ""),
            summary = obj.optString("summary", ""),
            totalEpisodes = obj.optInt("totalEpisodes", 0).coerceAtLeast(0),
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
