package com.hongguo.android

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.hongguo.android.data.LibraryStore
import com.hongguo.android.network.ApiResult
import com.hongguo.android.network.ContentRepository
import com.hongguo.android.network.HealthInfo
import com.hongguo.android.network.HttpContentRepository
import com.hongguo.android.network.SeriesDetail
import com.hongguo.android.player.PlayerScreen
import com.hongguo.android.ui.theme.HongGuoColors
import com.hongguo.android.ui.theme.HongGuoTheme
import com.hongguo.core.CoreVersion
import com.hongguo.core.Episode
import com.hongguo.core.PlaybackRules
import com.hongguo.core.Series
import com.hongguo.core.UserSettings
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 手机 / 平板 / 折叠屏主 Activity（单 Activity + Compose）。
 *
 * - enableEdgeToEdge：全面屏手势与状态栏/导航栏透明；
 * - 窗口宽度 < 600dp：底部导航（NavigationBar）；>= 600dp（平板、折叠屏展开）：NavigationRail 双栏；
 * - 当前页签、打开的剧集、正在播放的分集均使用 rememberSaveable 保存，旋转/折叠/分屏/进程重建后恢复；
 * - 触控目标不小于 48dp，交互元素带 contentDescription 语义；
 * - 播放页使用独立 ExoPlayer（见 PlayerScreen）；后台会话服务见 playback/PlaybackService。
 */
class MainActivity : ComponentActivity() {

    private val requestNotificationPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            // 拒绝通知权限不阻断本地功能；仅系统媒体通知不可见（后续可在设置页引导）。
            if (!granted) {
                // 无需额外处理，避免重复弹窗打扰用户。
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        requestNotificationPermissionIfNeeded()
        setContent {
            HongGuoTheme {
                HongGuoApp()
            }
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
            if (!granted) {
                requestNotificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }
}

/** 底部导航 / 侧栏的四个一级区域。 */
private enum class AppTab(val label: String, val glyph: String) {
    HOME("首页", "首"),
    SEARCH("搜索", "搜"),
    LIBRARY("资料库", "库"),
    SETTINGS("设置", "设"),
}

private sealed interface HealthState {
    data object Checking : HealthState
    data class Ok(val info: HealthInfo) : HealthState
    data class Failed(val message: String, val code: String) : HealthState
}

private sealed interface SearchState {
    data object Idle : SearchState
    data object EmptyQuery : SearchState
    data object Loading : SearchState
    data object Empty : SearchState
    data class Error(val message: String, val code: String) : SearchState
    data class Results(val items: List<Series>) : SearchState
}

private sealed interface DetailState {
    data object Loading : DetailState
    data class Error(val message: String, val code: String) : DetailState
    data class Loaded(val detail: SeriesDetail) : DetailState
}

@Composable
fun HongGuoApp() {
    val context = LocalContext.current
    val repository: ContentRepository = remember { HttpContentRepository(BuildConfig.HONGGUO_API_BASE) }
    val libraryStore: LibraryStore = remember { LibraryStore.shared(context) }

    var selectedTabName by rememberSaveable { mutableStateOf(AppTab.HOME.name) }
    var openedSeriesId by rememberSaveable { mutableStateOf("") }
    var playingSeriesId by rememberSaveable { mutableStateOf("") }
    var playingVid by rememberSaveable { mutableStateOf("") }
    var playingTitle by rememberSaveable { mutableStateOf("") }

    val selectedTab = remember(selectedTabName) {
        AppTab.entries.firstOrNull { it.name == selectedTabName } ?: AppTab.HOME
    }
    val openSeries: (Series) -> Unit = { series -> openedSeriesId = series.seriesId }
    val startPlay: (Series, Episode) -> Unit = { series, episode ->
        playingSeriesId = series.seriesId
        playingVid = episode.vid
        playingTitle = series.title
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
    ) {
        // 折叠屏展开 / 平板：可用宽度 >= 600dp 时切换为侧栏双栏布局；折叠回窄屏自动回到底部导航。
        val expanded = maxWidth >= 600.dp
        when {
            playingSeriesId.isNotEmpty() -> PlayerScreen(
                seriesId = playingSeriesId,
                initialVid = playingVid,
                seriesTitle = playingTitle,
                repository = repository,
                libraryStore = libraryStore,
                onEpisodeChanged = { episode -> playingVid = episode.vid },
                onClose = {
                    playingSeriesId = ""
                    playingVid = ""
                },
            )

            openedSeriesId.isNotEmpty() -> SeriesDetailScreen(
                seriesId = openedSeriesId,
                repository = repository,
                libraryStore = libraryStore,
                onBack = { openedSeriesId = "" },
                onPlay = { series, episode -> startPlay(series, episode) },
            )

            expanded -> Row(modifier = Modifier.fillMaxSize()) {
                NavigationRail(
                    header = {
                        Text(
                            text = stringResource(R.string.app_name),
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(vertical = 12.dp),
                        )
                    },
                ) {
                    AppTab.entries.forEach { tab ->
                        NavigationRailItem(
                            selected = tab == selectedTab,
                            onClick = { selectedTabName = tab.name },
                            icon = { Text(tab.glyph) },
                            label = { Text(tab.label) },
                            modifier = Modifier.semantics { contentDescription = tab.label },
                        )
                    }
                }
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight(),
                ) {
                    TabContent(selectedTab, repository, libraryStore, openSeries)
                }
            }

            else -> Scaffold(
                bottomBar = {
                    NavigationBar {
                        AppTab.entries.forEach { tab ->
                            NavigationBarItem(
                                selected = tab == selectedTab,
                                onClick = { selectedTabName = tab.name },
                                icon = { Text(tab.glyph) },
                                label = { Text(tab.label) },
                                modifier = Modifier.semantics { contentDescription = tab.label },
                            )
                        }
                    }
                },
            ) { innerPadding ->
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding),
                ) {
                    TabContent(selectedTab, repository, libraryStore, openSeries)
                }
            }
        }
    }
}

@Composable
private fun TabContent(
    tab: AppTab,
    repository: ContentRepository,
    libraryStore: LibraryStore,
    onOpenSeries: (Series) -> Unit,
) {
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Box(modifier = Modifier.widthIn(max = 1100.dp).fillMaxSize()) {
            when (tab) {
                AppTab.HOME -> HomeTab(repository)
                AppTab.SEARCH -> SearchTab(repository, onOpenSeries)
                AppTab.LIBRARY -> LibraryTab(libraryStore, onOpenSeries)
                AppTab.SETTINGS -> SettingsTab(libraryStore)
            }
        }
    }
}

// ---------- 首页 ----------

@Composable
private fun HomeTab(repository: ContentRepository) {
    var healthState by remember { mutableStateOf<HealthState>(HealthState.Checking) }
    var reloadToken by remember { mutableIntStateOf(0) }

    LaunchedEffect(reloadToken) {
        healthState = HealthState.Checking
        healthState = when (val result = withContext(Dispatchers.IO) { repository.health() }) {
            is ApiResult.Success -> HealthState.Ok(result.data)
            is ApiResult.Failure -> HealthState.Failed(result.message, result.code)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text(
            text = stringResource(R.string.home_title),
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
        )
        Text(
            text = stringResource(R.string.home_subtitle),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = stringResource(R.string.home_server_title),
                    style = MaterialTheme.typography.titleMedium,
                )
                when (val state = healthState) {
                    HealthState.Checking -> Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                        Text(text = stringResource(R.string.home_server_checking))
                    }

                    is HealthState.Ok -> Text(
                        text = stringResource(R.string.home_server_ok, state.info.name, state.info.version),
                        color = HongGuoColors.Success,
                        style = MaterialTheme.typography.bodyMedium,
                    )

                    is HealthState.Failed -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = stringResource(R.string.home_server_failed, "${state.message}（${state.code}）"),
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                        TextButton(
                            onClick = { reloadToken += 1 },
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            Text(text = stringResource(R.string.action_retry))
                        }
                    }
                }
                Text(
                    text = stringResource(R.string.home_server_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        Card(modifier = Modifier.fillMaxWidth()) {
            Text(
                text = stringResource(R.string.home_catalog_note),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(16.dp),
            )
        }
    }
}

// ---------- 搜索 ----------

@Composable
private fun SearchTab(repository: ContentRepository, onOpenSeries: (Series) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    var submittedQuery by rememberSaveable { mutableStateOf("") }
    var trigger by remember { mutableIntStateOf(0) }
    var state by remember { mutableStateOf<SearchState>(SearchState.Idle) }

    LaunchedEffect(trigger) {
        if (trigger == 0) return@LaunchedEffect
        val keyword = submittedQuery.trim()
        if (keyword.isEmpty()) {
            state = SearchState.EmptyQuery
            return@LaunchedEffect
        }
        state = SearchState.Loading
        state = when (val result = withContext(Dispatchers.IO) { repository.search(keyword) }) {
            is ApiResult.Success -> if (result.data.items.isEmpty()) SearchState.Empty else SearchState.Results(result.data.items)
            is ApiResult.Failure -> SearchState.Error(result.message, result.code)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp, vertical = 12.dp),
    ) {
        Text(
            text = stringResource(R.string.search_title),
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
        )
        Spacer(modifier = Modifier.height(12.dp))
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                modifier = Modifier
                    .weight(1f)
                    .semantics { contentDescription = "搜索关键词输入框" },
                singleLine = true,
                label = { Text(text = stringResource(R.string.search_placeholder)) },
            )
            Button(
                onClick = {
                    submittedQuery = query
                    trigger += 1
                },
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .semantics { contentDescription = "执行搜索" },
            ) {
                Text(text = stringResource(R.string.search_action))
            }
        }
        Spacer(modifier = Modifier.height(12.dp))

        when (val current = state) {
            SearchState.Idle, SearchState.EmptyQuery -> Text(
                text = stringResource(R.string.search_empty_query),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            SearchState.Loading -> Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                Text(text = stringResource(R.string.search_loading))
            }

            SearchState.Empty -> Text(
                text = stringResource(R.string.search_empty_result),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            is SearchState.Error -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = "${current.message}（${current.code}）",
                    color = MaterialTheme.colorScheme.error,
                )
                TextButton(
                    onClick = { trigger += 1 },
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(text = stringResource(R.string.action_retry))
                }
            }

            is SearchState.Results -> {
                Text(
                    text = stringResource(R.string.search_result_count, current.items.size),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(modifier = Modifier.height(8.dp))
                LazyColumn(
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    contentPadding = PaddingValues(bottom = 24.dp),
                ) {
                    items(current.items, key = { it.seriesId }) { series ->
                        SeriesRow(series = series, onClick = { onOpenSeries(series) })
                    }
                }
            }
        }
    }
}

@Composable
private fun SeriesRow(series: Series, onClick: () -> Unit) {
    val title = series.title.ifBlank { series.seriesId }
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clickable(onClick = onClick)
            .semantics { contentDescription = "打开剧集 $title" },
    ) {
        Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            val meta = buildString {
                if (series.totalEpisodes > 0) append("共 ${series.totalEpisodes} 集")
                if (series.summary.isNotBlank()) {
                    if (isNotEmpty()) append(" · ")
                    append(series.summary)
                }
            }
            if (meta.isNotBlank()) {
                Text(
                    text = meta,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

// ---------- 资料库 ----------

@Composable
private fun LibraryTab(libraryStore: LibraryStore, onOpenSeries: (Series) -> Unit) {
    // 进入该页签时重新读取本机存储（离开播放/详情页后重新组合，remember 会重新求值）。
    val items = remember { libraryStore.libraryItems() }
    val favorites = items.filter { it.favorite && !it.tombstone }
    val history = remember { libraryStore.historyEntries() }
    val titlesById = remember { items.associate { it.seriesId to it.title } }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            text = stringResource(R.string.library_title),
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
        )
        if (favorites.isEmpty() && history.isEmpty()) {
            Text(
                text = stringResource(R.string.library_empty),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (favorites.isNotEmpty()) {
            Text(
                text = stringResource(R.string.library_favorites_title),
                style = MaterialTheme.typography.titleMedium,
            )
            favorites.forEach { item ->
                SeriesRow(
                    series = Series(seriesId = item.seriesId, title = item.title, coverUrl = item.coverUrl, updatedAt = item.updatedAt),
                    onClick = { onOpenSeries(Series(seriesId = item.seriesId, title = item.title, coverUrl = item.coverUrl)) },
                )
            }
        }
        if (history.isNotEmpty()) {
            Text(
                text = stringResource(R.string.library_history_title),
                style = MaterialTheme.typography.titleMedium,
            )
            history.forEach { entry ->
                val title = titlesById[entry.seriesId]?.takeIf { it.isNotBlank() } ?: entry.seriesId
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 56.dp)
                        .clickable { onOpenSeries(Series(seriesId = entry.seriesId, title = title)) }
                        .semantics { contentDescription = "打开观看记录 $title" },
                ) {
                    Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                        Text(text = title, style = MaterialTheme.typography.titleMedium)
                        Text(
                            text = stringResource(
                                R.string.library_history_line,
                                entry.lastVidIndex,
                                formatPosition(entry.progress),
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
        Text(
            text = stringResource(R.string.library_local_note),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

// ---------- 设置 ----------

@Composable
private fun SettingsTab(libraryStore: LibraryStore) {
    var settings by remember { mutableStateOf(libraryStore.settings()) }
    val update: (Map<String, Any?>) -> Unit = { patch -> settings = libraryStore.updateSettings(patch) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            text = stringResource(R.string.settings_title),
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
        )

        Text(
            text = stringResource(R.string.settings_group_syncable),
            style = MaterialTheme.typography.titleMedium,
        )
        ToggleSettingRow(
            label = stringResource(R.string.settings_auto_next),
            checked = settings.playback.autoNext,
            onCheckedChange = { checked -> update(mapOf("playback.autoNext" to checked)) },
        )
        ToggleSettingRow(
            label = stringResource(R.string.settings_notifications),
            checked = settings.notifications.enabled,
            onCheckedChange = { checked -> update(mapOf("notifications.enabled" to checked)) },
        )
        SettingValueText(text = stringResource(R.string.settings_default_quality, settings.playback.defaultQuality))
        SettingValueText(text = stringResource(R.string.settings_volume, formatVolume(settings.playback.volume)))
        SettingValueText(text = stringResource(R.string.settings_theme, themeLabel(settings)))
        SettingValueText(text = stringResource(R.string.settings_locale, settings.locale))
        NoteText(text = stringResource(R.string.settings_sync_note))

        HorizontalDivider()
        Text(
            text = stringResource(R.string.settings_group_device),
            style = MaterialTheme.typography.titleMedium,
        )
        NoteText(text = stringResource(R.string.settings_device_note))

        HorizontalDivider()
        Text(
            text = stringResource(R.string.settings_about_title),
            style = MaterialTheme.typography.titleMedium,
        )
        SettingValueText(text = stringResource(R.string.settings_about_api, BuildConfig.HONGGUO_API_BASE))
        SettingValueText(
            text = stringResource(
                R.string.settings_about_version,
                BuildConfig.VERSION_NAME,
                CoreVersion.CORE_PROTOCOL_VERSION,
            ),
        )
        NoteText(text = stringResource(R.string.settings_storage_note))
    }
}

@Composable
private fun ToggleSettingRow(label: String, checked: Boolean, onCheckedChange: (Boolean) -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyLarge,
            modifier = Modifier.weight(1f),
        )
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            modifier = Modifier.semantics { contentDescription = label },
        )
    }
}

@Composable
private fun SettingValueText(text: String) {
    Text(text = text, style = MaterialTheme.typography.bodyMedium)
}

@Composable
private fun NoteText(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

// ---------- 剧集详情 ----------

@Composable
private fun SeriesDetailScreen(
    seriesId: String,
    repository: ContentRepository,
    libraryStore: LibraryStore,
    onBack: () -> Unit,
    onPlay: (Series, Episode) -> Unit,
) {
    var state by remember(seriesId) { mutableStateOf<DetailState>(DetailState.Loading) }
    var reloadToken by remember { mutableIntStateOf(0) }
    var favorite by remember(seriesId) {
        mutableStateOf(libraryStore.libraryItems().firstOrNull { it.seriesId == seriesId }?.favorite ?: false)
    }
    var resumeVid by remember(seriesId) { mutableStateOf("") }

    LaunchedEffect(seriesId, reloadToken) {
        state = DetailState.Loading
        state = when (val result = withContext(Dispatchers.IO) { repository.series(seriesId) }) {
            is ApiResult.Success -> {
                val detail = result.data
                val latest = libraryStore.latestProgressFor(seriesId)
                resumeVid = if (latest != null && !latest.completed && detail.episodes.any { it.vid == latest.vid }) latest.vid else ""
                DetailState.Loaded(detail)
            }

            is ApiResult.Failure -> DetailState.Error(result.message, result.code)
        }
    }

    BackHandler { onBack() }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(
                onClick = onBack,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .semantics { contentDescription = "返回上一页" },
            ) {
                Text(text = stringResource(R.string.action_back))
            }
            Spacer(modifier = Modifier.width(4.dp))
            val headerTitle = (state as? DetailState.Loaded)?.detail?.series?.title?.takeIf { it.isNotBlank() } ?: seriesId
            Text(
                text = headerTitle,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
        }

        when (val current = state) {
            DetailState.Loading -> CenterBox {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    CircularProgressIndicator(color = HongGuoColors.Accent)
                    Text(text = stringResource(R.string.detail_loading))
                }
            }

            is DetailState.Error -> CenterBox {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.padding(24.dp),
                ) {
                    Text(
                        text = "${current.message}（${current.code}）",
                        color = MaterialTheme.colorScheme.error,
                    )
                    Button(
                        onClick = { reloadToken += 1 },
                        modifier = Modifier.heightIn(min = 48.dp),
                    ) {
                        Text(text = stringResource(R.string.action_retry))
                    }
                }
            }

            is DetailState.Loaded -> {
                val detail = current.detail
                val episodes = PlaybackRules.sortEpisodes(detail.episodes)
                val resumeEpisode = episodes.firstOrNull { it.vid == resumeVid }
                val firstEpisode = resumeEpisode ?: episodes.firstOrNull()
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 16.dp),
                ) {
                    if (detail.series.summary.isNotBlank()) {
                        Text(
                            text = detail.series.summary,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 3,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = { firstEpisode?.let { episode -> onPlay(detail.series, episode) } },
                            enabled = firstEpisode != null,
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = 48.dp),
                        ) {
                            Text(
                                text = if (resumeEpisode != null) {
                                    stringResource(R.string.detail_play_resume, episodeLabel(resumeEpisode))
                                } else {
                                    stringResource(R.string.detail_play_first)
                                },
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        OutlinedButton(
                            onClick = {
                                val item = libraryStore.toggleFavorite(
                                    seriesId = detail.series.seriesId,
                                    title = detail.series.title,
                                    coverUrl = detail.series.coverUrl,
                                )
                                favorite = item.favorite
                            },
                            modifier = Modifier
                                .heightIn(min = 48.dp)
                                .semantics { contentDescription = if (favorite) "取消收藏" else "收藏" },
                        ) {
                            Text(text = stringResource(if (favorite) R.string.detail_favorite_remove else R.string.detail_favorite_add))
                        }
                    }
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(
                        text = stringResource(R.string.detail_episodes_title, episodes.size),
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    if (episodes.isEmpty()) {
                        Text(
                            text = stringResource(R.string.detail_empty_episodes),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else {
                        LazyColumn(
                            modifier = Modifier.fillMaxSize(),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                            contentPadding = PaddingValues(bottom = 24.dp),
                        ) {
                            items(episodes, key = { it.vid }) { episode ->
                                EpisodeRow(
                                    episode = episode,
                                    highlighted = episode.vid == resumeVid,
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
private fun EpisodeRow(episode: Episode, highlighted: Boolean, onClick: () -> Unit) {
    val label = episodeLabel(episode)
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(onClick = onClick)
            .semantics { contentDescription = "播放$label" },
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = if (highlighted) FontWeight.SemiBold else FontWeight.Normal,
                color = if (highlighted) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (highlighted) {
                Text(
                    text = "上次看到这里",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
        }
    }
}

@Composable
private fun CenterBox(content: @Composable () -> Unit) {
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        content()
    }
}

// ---------- 格式化辅助 ----------

private fun episodeLabel(episode: Episode): String {
    val index = episode.vidIndex
    return if (index > 0) {
        if (episode.title.isNotBlank()) "第 $index 集 · ${episode.title}" else "第 $index 集"
    } else {
        episode.title.ifBlank { episode.vid }
    }
}

private fun themeLabel(settings: UserSettings): String = when (settings.theme) {
    "light" -> "浅色"
    "dark" -> "深色"
    else -> "跟随系统"
}

private fun formatVolume(volume: Float): String = "${(volume.coerceIn(0f, 1f) * 100).toInt()}%"

private fun formatPosition(seconds: Double): String {
    if (!seconds.isFinite() || seconds <= 0.0) return "00:00"
    val total = seconds.toLong()
    val minutes = total / 60
    val secs = total % 60
    return String.format(Locale.US, "%02d:%02d", minutes, secs)
}
