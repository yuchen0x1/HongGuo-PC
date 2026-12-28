package com.hongguo.tv

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.foundation.lazy.list.TvLazyColumn
import androidx.tv.foundation.lazy.list.TvLazyRow
import androidx.tv.material3.Text
import com.hongguo.core.Episode
import com.hongguo.core.PlaybackRules
import com.hongguo.core.Series
import com.hongguo.tv.data.TvHomeSection
import com.hongguo.tv.data.TvRepository
import com.hongguo.tv.data.TvResult
import com.hongguo.tv.data.TvSeriesDetail
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 电视端 D-pad 焦点记忆表：id -> FocusRequester。
 * 与 rememberSaveable 保存的 lastFocusId 配合，在重组/数据加载/从播放页返回后恢复焦点。
 */
internal class FocusRegistry {
    private val requesters = LinkedHashMap<String, FocusRequester>()

    fun register(id: String, requester: FocusRequester) {
        requesters[id] = requester
    }

    fun unregister(id: String, requester: FocusRequester) {
        if (requesters[id] === requester) requesters.remove(id)
    }

    /** 请求指定 id 的焦点；元素不在组合树（如懒加载未组合或已离开）时返回 false。 */
    fun request(id: String): Boolean {
        val requester = requesters[id] ?: return false
        return runCatching { requester.requestFocus() }.isSuccess
    }

    /** 兜底：请求当前已注册的第一个可用焦点。 */
    fun requestFirstAvailable(): Boolean {
        for (requester in requesters.values) {
            if (runCatching { requester.requestFocus() }.isSuccess) return true
        }
        return false
    }
}

/**
 * 焦点可聚焦卡片修饰符：D-pad 聚焦时放大 + 高亮边框，并把焦点 id 写入焦点记忆。
 * clickable 使元素可被 D-pad 方向键导航、确认键触发。
 */
@Composable
private fun Modifier.tvFocusCard(
    id: String,
    registry: FocusRegistry,
    onFocused: (String) -> Unit,
    shape: RoundedCornerShape,
    onClick: () -> Unit,
): Modifier {
    val requester = remember(id) { FocusRequester() }
    var focused by remember(id) { mutableStateOf(false) }
    DisposableEffect(id) {
        registry.register(id, requester)
        onDispose { registry.unregister(id, requester) }
    }
    return this
        .scale(if (focused) 1.06f else 1f)
        .border(
            width = if (focused) 3.dp else 1.dp,
            color = if (focused) TvColors.FocusRing else TvColors.SurfaceVariant,
            shape = shape,
        )
        .clip(shape)
        .focusRequester(requester)
        .onFocusChanged { state ->
            focused = state.isFocused
            if (state.isFocused) onFocused(id)
        }
        .clickable(onClick = onClick)
}

private enum class TvSection(val labelRes: Int, val glyph: String) {
    HOME(R.string.tv_nav_home, "首"),
    SEARCH(R.string.tv_nav_search, "搜"),
    MINE(R.string.tv_nav_mine, "我"),
}

private sealed interface HomeUiState {
    data object Loading : HomeUiState
    data class Loaded(val sections: List<TvHomeSection>) : HomeUiState
    data class Error(val message: String, val code: String) : HomeUiState
}

private sealed interface SearchUiState {
    data object Idle : SearchUiState
    data object Empty : SearchUiState
    data object Loading : SearchUiState
    data class Loaded(val items: List<Series>) : SearchUiState
    data class Error(val message: String, val code: String) : SearchUiState
}

private sealed interface DetailUiState {
    data object Loading : DetailUiState
    data class Loaded(val detail: TvSeriesDetail) : DetailUiState
    data class Error(val message: String, val code: String) : DetailUiState
}

private const val KIND_NAV = "nav"
private const val KIND_HOME = "home"
private const val KIND_SEARCH = "search"
private const val KIND_EPISODE = "ep"

private fun navId(section: TvSection): String = "$KIND_NAV:${section.name}"

private fun homeCardId(sectionId: String, seriesId: String): String = "$KIND_HOME:$sectionId:$seriesId"

private fun searchResultId(seriesId: String): String = "$KIND_SEARCH:result:$seriesId"

private fun episodeCardId(seriesId: String, vid: String): String = "$KIND_EPISODE:$seriesId:$vid"

/**
 * 电视端独立首页（10 英尺布局，非手机 UI 放大）：
 * - 顶栏「首页 / 搜索 / 我的」+ TvLazyColumn 内容架 + 每行 TvLazyRow 卡片；
 * - 遥控器方向键移动焦点，确认键打开剧集/分集；聚焦卡片放大并显示高亮边框；
 * - 焦点记忆：lastFocusId 通过 rememberSaveable 保存在 TvApp，页面/数据切换后用 FocusRequester 恢复；
 * - 大字号（标题 34sp / 行标题 24sp / 卡片标题 20sp）、充足留白与安全边距（水平 56dp）。
 */
@Composable
fun TvHomeScreen(
    repository: TvRepository,
    lastFocusId: String,
    onFocusIdChanged: (String) -> Unit,
    onPlay: (Series, Episode) -> Unit,
) {
    var sectionName by rememberSaveable { mutableStateOf(TvSection.HOME.name) }
    val section = remember(sectionName) { TvSection.entries.firstOrNull { it.name == sectionName } ?: TvSection.HOME }
    var openedSeriesId by rememberSaveable { mutableStateOf("") }

    val registry = remember { FocusRegistry() }

    if (openedSeriesId.isNotEmpty()) {
        TvDetailScreen(
            seriesId = openedSeriesId,
            repository = repository,
            registry = registry,
            lastFocusId = lastFocusId,
            onFocused = onFocusIdChanged,
            onBack = { openedSeriesId = "" },
            onPlay = onPlay,
        )
    } else {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(TvColors.Canvas),
        ) {
            // 顶栏
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 56.dp, vertical = 28.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(28.dp),
            ) {
                Text(
                    text = stringResource(R.string.app_name),
                    color = TvColors.TextPrimary,
                    fontSize = 34.sp,
                    fontWeight = FontWeight.Bold,
                )
                Spacer(modifier = Modifier.width(12.dp))
                TvSection.entries.forEach { item ->
                    TvTopTab(
                        id = navId(item),
                        label = stringResource(item.labelRes),
                        selected = item == section,
                        registry = registry,
                        onFocused = onFocusIdChanged,
                        onClick = {
                            sectionName = item.name
                            openedSeriesId = ""
                        },
                    )
                }
            }

            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 56.dp),
            ) {
                when (section) {
                    TvSection.HOME -> TvHomeShelf(
                        repository = repository,
                        registry = registry,
                        onFocused = onFocusIdChanged,
                        onOpenSeries = { series -> openedSeriesId = series.seriesId },
                    )

                    TvSection.SEARCH -> TvSearchShelf(
                        repository = repository,
                        registry = registry,
                        onFocused = onFocusIdChanged,
                        onOpenSeries = { series -> openedSeriesId = series.seriesId },
                    )

                    TvSection.MINE -> TvMinePane(
                        repository = repository,
                        registry = registry,
                        onFocused = onFocusIdChanged,
                    )
                }
            }
        }

        // 聚焦恢复：页签切换或数据加载完成后，优先恢复上次焦点 id，否则聚焦当前第一个可用项。
        LaunchedEffect(section, openedSeriesId) {
            if (lastFocusId.isNotEmpty() && registry.request(lastFocusId)) return@LaunchedEffect
            registry.requestFirstAvailable()
        }
    }
}

@Composable
private fun TvTopTab(
    id: String,
    label: String,
    selected: Boolean,
    registry: FocusRegistry,
    onFocused: (String) -> Unit,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(10.dp)
    Box(
        modifier = Modifier
            .tvFocusCard(id = id, registry = registry, onFocused = onFocused, shape = shape, onClick = onClick)
            .background(if (selected) TvColors.AccentDeep else TvColors.Surface)
            .padding(horizontal = 22.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            color = if (selected) Color.White else TvColors.TextSecondary,
            fontSize = 22.sp,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
        )
    }
}

// ---------- 首页内容架 ----------

@Composable
private fun TvHomeShelf(
    repository: TvRepository,
    registry: FocusRegistry,
    onFocused: (String) -> Unit,
    onOpenSeries: (Series) -> Unit,
) {
    var state by remember { mutableStateOf<HomeUiState>(HomeUiState.Loading) }
    var reloadToken by remember { mutableIntStateOf(0) }

    LaunchedEffect(reloadToken) {
        state = HomeUiState.Loading
        state = when (val result = withContext(Dispatchers.IO) { repository.homeSections() }) {
            is TvResult.Ok -> HomeUiState.Loaded(result.data)
            is TvResult.Err -> HomeUiState.Error(result.message, result.code)
        }
    }

    // 数据变化后恢复焦点（首次进入或重试成功后聚焦第一个卡片）
    LaunchedEffect(state) {
        registry.requestFirstAvailable()
    }

    TvLazyColumn(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(24.dp),
        contentPadding = PaddingValues(bottom = 48.dp),
    ) {
        when (val current = state) {
            HomeUiState.Loading -> item {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                    modifier = Modifier.padding(top = 24.dp),
                ) {
                    Text(text = stringResource(R.string.tv_loading), color = TvColors.TextSecondary, fontSize = 20.sp)
                }
            }

            is HomeUiState.Error -> item {
                Column(verticalArrangement = Arrangement.spacedBy(16.dp), modifier = Modifier.padding(top = 24.dp)) {
                    Text(
                        text = "${current.message}（${current.code}）",
                        color = TvColors.Danger,
                        fontSize = 22.sp,
                    )
                    TvActionButton(
                        id = "$KIND_HOME:retry",
                        label = stringResource(R.string.tv_retry),
                        registry = registry,
                        onFocused = onFocused,
                        onClick = { reloadToken += 1 },
                    )
                }
            }

            is HomeUiState.Loaded -> {
                if (current.sections.isEmpty()) {
                    item {
                        Text(
                            text = stringResource(R.string.tv_empty_home),
                            color = TvColors.TextSecondary,
                            fontSize = 22.sp,
                            modifier = Modifier.padding(top = 24.dp),
                        )
                    }
                } else {
                    current.sections.forEach { shelf ->
                        item(key = "title:${shelf.id}") {
                            Column {
                                Text(
                                    text = shelf.title.ifBlank { shelf.id },
                                    color = TvColors.TextPrimary,
                                    fontSize = 26.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.padding(bottom = 14.dp),
                                )
                                TvLazyRow(
                                    horizontalArrangement = Arrangement.spacedBy(20.dp),
                                    contentPadding = PaddingValues(vertical = 8.dp),
                                ) {
                                    items(count = shelf.items.size, key = { index -> "${shelf.id}:${shelf.items[index].seriesId}" }) { index ->
                                        val series = shelf.items[index]
                                        TvSeriesCard(
                                            id = homeCardId(shelf.id, series.seriesId),
                                            series = series,
                                            registry = registry,
                                            onFocused = onFocused,
                                            onClick = { onOpenSeries(series) },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TvSeriesCard(
    id: String,
    series: Series,
    registry: FocusRegistry,
    onFocused: (String) -> Unit,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(14.dp)
    Column(
        modifier = Modifier
            .tvFocusCard(id = id, registry = registry, onFocused = onFocused, shape = shape, onClick = onClick)
            .background(TvColors.Surface)
            .padding(18.dp)
            .width(220.dp)
            .height(150.dp),
        verticalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = series.title.ifBlank { series.seriesId },
            color = TvColors.TextPrimary,
            fontSize = 20.sp,
            fontWeight = FontWeight.SemiBold,
            lineHeight = 26.sp,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
        )
        if (series.totalEpisodes > 0) {
            Text(
                text = stringResource(R.string.tv_home_section_episodes, series.totalEpisodes),
                color = TvColors.TextSecondary,
                fontSize = 15.sp,
            )
        }
    }
}

@Composable
private fun TvActionButton(
    id: String,
    label: String,
    registry: FocusRegistry,
    onFocused: (String) -> Unit,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(10.dp)
    Box(
        modifier = Modifier
            .tvFocusCard(id = id, registry = registry, onFocused = onFocused, shape = shape, onClick = onClick)
            .background(TvColors.AccentDeep)
            .padding(horizontal = 26.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text = label, color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
    }
}

// ---------- 搜索 ----------

@Composable
private fun TvSearchShelf(
    repository: TvRepository,
    registry: FocusRegistry,
    onFocused: (String) -> Unit,
    onOpenSeries: (Series) -> Unit,
) {
    var query by rememberSaveable { mutableStateOf("") }
    var state by remember { mutableStateOf<SearchUiState>(SearchUiState.Idle) }
    val scope = rememberCoroutineScope()

    val submit: () -> Unit = {
        val keyword = query.trim()
        if (keyword.isEmpty()) {
            state = SearchUiState.Empty
        } else {
            state = SearchUiState.Loading
            scope.launch {
                state = when (val result = withContext(Dispatchers.IO) { repository.search(keyword) }) {
                    is TvResult.Ok -> if (result.data.isEmpty()) SearchUiState.Empty else SearchUiState.Loaded(result.data)
                    is TvResult.Err -> SearchUiState.Error(result.message, result.code)
                }
                registry.requestFirstAvailable()
            }
        }
    }

    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Text(
            text = stringResource(R.string.tv_nav_search),
            color = TvColors.TextPrimary,
            fontSize = 28.sp,
            fontWeight = FontWeight.SemiBold,
        )
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            TvSearchField(
                id = "$KIND_SEARCH:input",
                value = query,
                placeholder = stringResource(R.string.tv_search_placeholder),
                registry = registry,
                onFocused = onFocused,
                onValueChange = { query = it },
            )
            TvActionButton(
                id = "$KIND_SEARCH:submit",
                label = stringResource(R.string.tv_search_action),
                registry = registry,
                onFocused = onFocused,
                onClick = submit,
            )
        }
        Text(
            text = stringResource(R.string.tv_search_hint),
            color = TvColors.TextSecondary,
            fontSize = 16.sp,
        )

        when (val current = state) {
            SearchUiState.Idle, SearchUiState.Empty -> Text(
                text = if (current == SearchUiState.Empty) {
                    stringResource(R.string.tv_search_empty_result)
                } else {
                    stringResource(R.string.tv_search_hint)
                },
                color = TvColors.TextSecondary,
                fontSize = 20.sp,
            )

            SearchUiState.Loading -> Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Text(text = stringResource(R.string.tv_loading), color = TvColors.TextSecondary, fontSize = 20.sp)
            }

            is SearchUiState.Error -> Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(text = "${current.message}（${current.code}）", color = TvColors.Danger, fontSize = 20.sp)
                TvActionButton(
                    id = "$KIND_SEARCH:retry",
                    label = stringResource(R.string.tv_retry),
                    registry = registry,
                    onFocused = onFocused,
                    onClick = submit,
                )
            }

            is SearchUiState.Loaded -> TvLazyRow(
                horizontalArrangement = Arrangement.spacedBy(20.dp),
                contentPadding = PaddingValues(vertical = 8.dp),
            ) {
                items(count = current.items.size, key = { index -> current.items[index].seriesId }) { index ->
                    val series = current.items[index]
                    TvSeriesCard(
                        id = searchResultId(series.seriesId),
                        series = series,
                        registry = registry,
                        onFocused = onFocused,
                        onClick = { onOpenSeries(series) },
                    )
                }
            }
        }
    }
}

@Composable
private fun TvSearchField(
    id: String,
    value: String,
    placeholder: String,
    registry: FocusRegistry,
    onFocused: (String) -> Unit,
    onValueChange: (String) -> Unit,
) {
    val requester = remember(id) { FocusRequester() }
    var focused by remember(id) { mutableStateOf(false) }
    DisposableEffect(id) {
        registry.register(id, requester)
        onDispose { registry.unregister(id, requester) }
    }
    val shape = RoundedCornerShape(10.dp)
    Box(
        modifier = Modifier
            .width(520.dp)
            .border(
                width = if (focused) 3.dp else 1.dp,
                color = if (focused) TvColors.FocusRing else TvColors.SurfaceVariant,
                shape = shape,
            )
            .clip(shape)
            .background(TvColors.Surface)
            .padding(horizontal = 20.dp, vertical = 14.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        // 焦点注册在 BasicTextField 自身（可聚焦节点）上，外层 Box 只负责边框/背景样式。
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = TextStyle(color = TvColors.TextPrimary, fontSize = 22.sp),
            cursorBrush = SolidColor(TvColors.Accent),
            modifier = Modifier
                .fillMaxWidth()
                .focusRequester(requester)
                .onFocusChanged { state ->
                    focused = state.isFocused
                    if (state.isFocused) onFocused(id)
                },
        )
        if (value.isEmpty()) {
            Text(text = placeholder, color = TvColors.TextSecondary, fontSize = 22.sp)
        }
    }
}

// ---------- 我的 ----------

@Composable
private fun TvMinePane(
    repository: TvRepository,
    registry: FocusRegistry,
    onFocused: (String) -> Unit,
) {
    var healthText by remember { mutableStateOf<String?>(null) }
    var reloadToken by remember { mutableIntStateOf(0) }

    LaunchedEffect(reloadToken) {
        healthText = null
        healthText = when (val result = withContext(Dispatchers.IO) { repository.health() }) {
            is TvResult.Ok -> result.data
            is TvResult.Err -> "${result.message}（${result.code}）"
        }
    }

    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        Text(
            text = stringResource(R.string.tv_mine_title),
            color = TvColors.TextPrimary,
            fontSize = 28.sp,
            fontWeight = FontWeight.SemiBold,
        )
        Text(
            text = healthText?.let { stringResource(R.string.tv_mine_server, it) }
                ?: stringResource(R.string.tv_mine_server_checking),
            color = TvColors.TextSecondary,
            fontSize = 20.sp,
        )
        TvActionButton(
            id = "$KIND_HOME:mine-refresh",
            label = stringResource(R.string.tv_retry),
            registry = registry,
            onFocused = onFocused,
            onClick = { reloadToken += 1 },
        )
        Text(
            text = stringResource(R.string.tv_mine_note),
            color = TvColors.TextSecondary,
            fontSize = 18.sp,
            modifier = Modifier.width(760.dp),
        )
        Text(
            text = stringResource(R.string.tv_mine_download_note),
            color = TvColors.TextSecondary,
            fontSize = 18.sp,
            modifier = Modifier.width(760.dp),
        )
    }
}

// ---------- 剧集详情 / 选集 ----------

@Composable
private fun TvDetailScreen(
    seriesId: String,
    repository: TvRepository,
    registry: FocusRegistry,
    lastFocusId: String,
    onFocused: (String) -> Unit,
    onBack: () -> Unit,
    onPlay: (Series, Episode) -> Unit,
) {
    var state by remember(seriesId) { mutableStateOf<DetailUiState>(DetailUiState.Loading) }
    var reloadToken by remember { mutableIntStateOf(0) }

    LaunchedEffect(seriesId, reloadToken) {
        state = DetailUiState.Loading
        state = when (val result = withContext(Dispatchers.IO) { repository.series(seriesId) }) {
            is TvResult.Ok -> DetailUiState.Loaded(result.data)
            is TvResult.Err -> DetailUiState.Error(result.message, result.code)
        }
    }

    // 返回该剧详情时恢复上次焦点（例如上次停留的分集），否则聚焦第一个可用项。
    LaunchedEffect(seriesId, state) {
        if (lastFocusId.isNotEmpty() && registry.request(lastFocusId)) return@LaunchedEffect
        registry.requestFirstAvailable()
    }

    BackHandler { onBack() }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(TvColors.Canvas)
            .padding(horizontal = 56.dp, vertical = 28.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(24.dp),
        ) {
            TvActionButton(
                id = "$KIND_HOME:detail-back",
                label = stringResource(R.string.tv_back),
                registry = registry,
                onFocused = onFocused,
                onClick = onBack,
            )
            val heading = (state as? DetailUiState.Loaded)?.detail?.series?.title?.takeIf { it.isNotBlank() } ?: seriesId
            Text(
                text = heading,
                color = TvColors.TextPrimary,
                fontSize = 32.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        when (val current = state) {
            DetailUiState.Loading -> Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Text(text = stringResource(R.string.tv_loading), color = TvColors.TextSecondary, fontSize = 20.sp)
            }

            is DetailUiState.Error -> Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(text = "${current.message}（${current.code}）", color = TvColors.Danger, fontSize = 22.sp)
                TvActionButton(
                    id = "$KIND_HOME:detail-retry",
                    label = stringResource(R.string.tv_retry),
                    registry = registry,
                    onFocused = onFocused,
                    onClick = { reloadToken += 1 },
                )
            }

            is DetailUiState.Loaded -> {
                val detail = current.detail
                val episodes = PlaybackRules.sortEpisodes(detail.episodes)
                Row(
                    modifier = Modifier.fillMaxSize(),
                    horizontalArrangement = Arrangement.spacedBy(32.dp),
                ) {
                    Column(
                        modifier = Modifier
                            .width(340.dp)
                            .fillMaxHeight(),
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Text(
                            text = stringResource(R.string.tv_detail_title),
                            color = TvColors.TextPrimary,
                            fontSize = 24.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        if (detail.series.summary.isNotBlank()) {
                            Text(
                                text = detail.series.summary,
                                color = TvColors.TextSecondary,
                                fontSize = 18.sp,
                                lineHeight = 26.sp,
                                maxLines = 8,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Text(
                            text = stringResource(R.string.tv_detail_play_hint),
                            color = TvColors.TextSecondary,
                            fontSize = 16.sp,
                        )
                    }

                    if (episodes.isEmpty()) {
                        Text(
                            text = stringResource(R.string.tv_detail_empty),
                            color = TvColors.TextSecondary,
                            fontSize = 22.sp,
                        )
                    } else {
                        TvLazyColumn(
                            modifier = Modifier.fillMaxSize(),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                            contentPadding = PaddingValues(bottom = 48.dp),
                        ) {
                            items(count = episodes.size, key = { index -> episodes[index].vid }) { index ->
                                val episode = episodes[index]
                                TvEpisodeRow(
                                    id = episodeCardId(seriesId, episode.vid),
                                    episode = episode,
                                    registry = registry,
                                    onFocused = onFocused,
                                    onClick = { onPlay(detail.series, episode) },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TvEpisodeRow(
    id: String,
    episode: Episode,
    registry: FocusRegistry,
    onFocused: (String) -> Unit,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(12.dp)
    val index = if (episode.vidIndex > 0) episode.vidIndex else 0
    val label = if (index > 0) "第 $index 集${if (episode.title.isNotBlank()) " · ${episode.title}" else ""}" else episode.title.ifBlank { episode.vid }
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .tvFocusCard(id = id, registry = registry, onFocused = onFocused, shape = shape, onClick = onClick)
            .background(TvColors.Surface)
            .padding(horizontal = 22.dp, vertical = 16.dp),
    ) {
        Text(
            text = label,
            color = TvColors.TextPrimary,
            fontSize = 22.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
