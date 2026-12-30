package com.hongguo.android.player

import android.content.ComponentName
import android.os.Bundle
import android.view.ViewGroup
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.media3.ui.PlayerView
import com.hongguo.android.R
import com.hongguo.android.data.LibraryStore
import com.hongguo.android.network.ApiResult
import com.hongguo.android.network.ContentRepository
import com.hongguo.android.network.PlayInfo
import com.hongguo.android.network.SeriesDetail
import com.hongguo.android.playback.PlaybackService
import com.hongguo.android.playback.PlaybackIdentityKeys
import com.hongguo.android.ui.theme.HongGuoColors
import com.hongguo.core.Episode
import com.hongguo.core.PlaybackIntent
import com.hongguo.core.PlaybackProgress
import com.hongguo.core.PlaybackRules
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext

private sealed interface PlaybackControllerState {
    data object Connecting : PlaybackControllerState
    data class Connected(val controller: MediaController) : PlaybackControllerState
    data class Failed(val errorType: String) : PlaybackControllerState
}

@Composable
private fun rememberPlaybackController(retryToken: Int): PlaybackControllerState {
    val context = LocalContext.current
    val sessionToken = remember(context) {
        SessionToken(context, ComponentName(context, PlaybackService::class.java))
    }
    var state by remember(context, retryToken) {
        mutableStateOf<PlaybackControllerState>(PlaybackControllerState.Connecting)
    }

    DisposableEffect(sessionToken, retryToken) {
        var disposed = false
        state = PlaybackControllerState.Connecting
        val listener = object : MediaController.Listener {
            override fun onDisconnected(controller: MediaController) {
                if (!disposed) state = PlaybackControllerState.Failed("SESSION_DISCONNECTED")
            }
        }
        val future = MediaController.Builder(context, sessionToken)
            .setListener(listener)
            .buildAsync()
        future.addListener(
            {
                if (!disposed) {
                    state = try {
                        PlaybackControllerState.Connected(future.get())
                    } catch (error: Exception) {
                        PlaybackControllerState.Failed(error.javaClass.simpleName.take(48))
                    }
                }
            },
            ContextCompat.getMainExecutor(context),
        )
        onDispose {
            disposed = true
            MediaController.releaseFuture(future)
        }
    }
    return state
}

internal data class PlaybackMediaMetadata(
    val mediaId: String,
    val seriesId: String,
    val vid: String,
    val vidIndex: Int,
    val title: String,
    val subtitle: String,
    val artist: String,
)

internal fun playbackStartPositionMs(progress: PlaybackProgress?, durationSec: Double?): Long =
    (PlaybackRules.resumePosition(progress, durationSec) * 1_000.0).toLong()

internal fun isProgressForActiveMediaItem(activeMediaId: String?, seriesId: String, vid: String): Boolean =
    activeMediaId == "$seriesId:$vid"

/** 分集详情（含 vidIndex 与时长）加载完成或已失败后，才准备播放，避免首帧媒体项写成第 0 集。 */
internal fun shouldPreparePlayback(hasSource: Boolean, detailResolved: Boolean): Boolean =
    hasSource && detailResolved

internal fun playbackMediaMetadata(
    seriesId: String,
    seriesTitle: String,
    episode: Episode?,
    vid: String,
): PlaybackMediaMetadata = PlaybackMediaMetadata(
    mediaId = "$seriesId:$vid",
    seriesId = seriesId,
    vid = vid,
    vidIndex = episode?.vidIndex ?: 0,
    title = seriesTitle.ifBlank { "红果短剧" },
    subtitle = episode?.title?.ifBlank { "第 ${episode.vidIndex} 集" } ?: "第 $vid 集",
    artist = "红果短剧",
)

internal fun buildPlaybackMediaItem(
    seriesId: String,
    seriesTitle: String,
    episode: Episode?,
    vid: String,
    url: String,
): MediaItem {
    val metadata = playbackMediaMetadata(seriesId, seriesTitle, episode, vid)
    return MediaItem.Builder()
        .setMediaId(metadata.mediaId)
        .setUri(url)
        .setMediaMetadata(
            MediaMetadata.Builder()
                .setTitle(metadata.title)
                .setSubtitle(metadata.subtitle)
                .setArtist(metadata.artist)
                .setExtras(
                    Bundle().apply {
                        putString(PlaybackIdentityKeys.SERIES_ID, metadata.seriesId)
                        putString(PlaybackIdentityKeys.VID, metadata.vid)
                        putInt(PlaybackIdentityKeys.VID_INDEX, metadata.vidIndex)
                    },
                )
                .build(),
        )
        .build()
}

/**
 * 播放页（Compose + Media3 MediaController + PlayerView）。
 *
 * - 通过 ContentRepository.play() 获取播放地址（不写日志、不落盘）；
 * - MediaController 连接 PlaybackService 的唯一播放器，系统通知/耳机控制与页面同步；
 * - Player.Listener 监听播放状态 / 播放中 / 错误并更新界面；
 * - 切集：使用 :core 的 pickNextEpisode（按 vidIndex 排序，尊重自动连播设置）；
 * - 退出页面时保存进度并释放 controller future，服务端播放器可继续后台播放；
 * - 结束后自动连播下一集（若存在且 autoNext=true）。
 */
@Composable
fun PlayerScreen(
    seriesId: String,
    initialVid: String,
    seriesTitle: String,
    repository: ContentRepository,
    libraryStore: LibraryStore,
    onEpisodeChanged: (Episode) -> Unit,
    onClose: () -> Unit,
) {
    val context = LocalContext.current
    var vid by rememberSaveable(seriesId) { mutableStateOf(initialVid) }
    var reloadToken by remember { mutableIntStateOf(0) }
    var controllerRetryToken by remember { mutableIntStateOf(0) }
    var detail by remember(seriesId) { mutableStateOf<SeriesDetail?>(null) }
    var detailFailed by remember(seriesId) { mutableStateOf(false) }
    var playInfo by remember(seriesId, vid, reloadToken) { mutableStateOf<PlayInfo?>(null) }
    var playError by remember(seriesId, vid, reloadToken) { mutableStateOf<String?>(null) }
    var statusLabel by remember { mutableStateOf(context.getString(R.string.player_status_idle)) }
    var isPlaying by remember { mutableStateOf(false) }
    var pendingNextVid by remember { mutableStateOf("") }
    val autoNext = remember { libraryStore.settings().playback.autoNext }

    val connection = rememberPlaybackController(controllerRetryToken)
    val controller = (connection as? PlaybackControllerState.Connected)?.controller
    val currentController = rememberUpdatedState(controller)
    val currentVid = rememberUpdatedState(vid)
    val currentDetail = rememberUpdatedState(detail)
    val currentAutoNext = rememberUpdatedState(autoNext)

    // 保存进度（使用 rememberUpdatedState 让 DisposableEffect / 定时循环始终读到最新 vid 与剧集信息）
    val persistProgress = rememberUpdatedState<(Double, Double, PlaybackIntent) -> Unit> { positionSec, durationSec, intent ->
        val activeVid = currentVid.value
        val activeController = currentController.value
        if (
            activeVid.isNotEmpty() &&
            activeController != null &&
            isProgressForActiveMediaItem(activeController.currentMediaItem?.mediaId, seriesId, activeVid)
        ) {
            val episode = currentDetail.value?.episodes?.firstOrNull { it.vid == activeVid }
            val safeDuration = if (durationSec.isFinite() && durationSec > 0.0) durationSec else (episode?.durationSec ?: 0.0)
            val safePosition = if (positionSec.isFinite() && positionSec > 0.0) positionSec else 0.0
            val completed = PlaybackRules.isCompleted(safePosition, safeDuration)
            libraryStore.recordProgress(
                PlaybackProgress(
                    seriesId = seriesId,
                    vid = activeVid,
                    vidIndex = episode?.vidIndex ?: 0,
                    positionSec = safePosition,
                    durationSec = safeDuration,
                    completed = completed,
                    intent = intent,
                    resetGeneration = 0,
                    updatedAt = System.currentTimeMillis(),
                    updatedBy = "android",
                ),
            )
        }
    }

    // 1) 加载分集列表
    LaunchedEffect(seriesId) {
        detailFailed = false
        when (val result = withContext(Dispatchers.IO) { repository.series(seriesId) }) {
            is ApiResult.Success -> detail = result.data
            is ApiResult.Failure -> detailFailed = true
        }
    }

    // 2) 获取当前分集的播放地址
    LaunchedEffect(seriesId, vid, reloadToken) {
        playInfo = null
        playError = null
        when (val result = withContext(Dispatchers.IO) { repository.play(seriesId, vid) }) {
            is ApiResult.Success -> {
                if (result.data.sources.isEmpty()) {
                    playError = context.getString(R.string.player_no_source)
                } else {
                    playInfo = result.data
                }
            }
            is ApiResult.Failure -> playError = "${result.message}（${result.code}）"
        }
    }

    // 3) 播放地址与分集详情就绪 -> 设置媒体项并开始播放（地址不写日志）
    val detailResolved = detail != null || detailFailed
    val episodeForVid = detail?.episodes?.firstOrNull { it.vid == vid }
    LaunchedEffect(seriesId, vid, playInfo, episodeForVid?.vidIndex, detailResolved, controller) {
        val activeController = controller ?: return@LaunchedEffect
        val source = playInfo?.sources?.firstOrNull() ?: return@LaunchedEffect
        if (!shouldPreparePlayback(hasSource = true, detailResolved = detailResolved)) return@LaunchedEffect
        val savedProgress = libraryStore.progressFor(seriesId, vid)
        activeController.setMediaItem(
            buildPlaybackMediaItem(seriesId, seriesTitle, episodeForVid, vid, source.url),
            playbackStartPositionMs(savedProgress, episodeForVid?.durationSec),
        )
        activeController.prepare()
        activeController.playWhenReady = true
    }

    LaunchedEffect(controller) {
        controller?.volume = libraryStore.settings().playback.volume.toFloat().coerceIn(0f, 1f)
    }

    // 4) 页面观察 service 中的唯一播放器，不再创建第二台 ExoPlayer。
    DisposableEffect(controller) {
        val activeController = controller ?: return@DisposableEffect onDispose { }
        val listener = object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                statusLabel = when (playbackState) {
                    Player.STATE_IDLE -> context.getString(R.string.player_status_idle)
                    Player.STATE_BUFFERING -> context.getString(R.string.player_status_buffering)
                    Player.STATE_READY -> context.getString(R.string.player_status_ready)
                    Player.STATE_ENDED -> context.getString(R.string.player_status_ended)
                    else -> context.getString(R.string.player_status_unknown)
                }
                if (playbackState == Player.STATE_ENDED) {
                    val durationSec = activeController.duration.takeIf { it != C.TIME_UNSET && it > 0 }?.div(1000.0) ?: 0.0
                    persistProgress.value(durationSec, durationSec, PlaybackIntent.SAMPLE)
                    val episodes = currentDetail.value?.episodes ?: emptyList()
                    val next = PlaybackRules.pickNextEpisode(episodes, currentVid.value, autoNext = currentAutoNext.value)
                    if (next != null) pendingNextVid = next.vid
                }
            }

            override fun onIsPlayingChanged(playing: Boolean) {
                isPlaying = playing
                if (!playing) {
                    // 暂停/缓冲时保存一次进度（显式意图，避免被自动采样覆盖）
                    val durationSec = activeController.duration.takeIf { it != C.TIME_UNSET && it > 0 }?.div(1000.0) ?: 0.0
                    persistProgress.value(activeController.currentPosition / 1000.0, durationSec, PlaybackIntent.EXPLICIT)
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                // 仅记录错误码名，不输出媒体地址
                playError = context.getString(R.string.player_error_prefix, error.errorCodeName)
            }
        }
        activeController.addListener(listener)
        onDispose { activeController.removeListener(listener) }
    }

    // 5) 自动连播：切换到下一集
    LaunchedEffect(pendingNextVid) {
        val nextVid = pendingNextVid
        if (nextVid.isEmpty()) return@LaunchedEffect
        val next = currentDetail.value?.episodes?.firstOrNull { it.vid == nextVid }
        if (next != null) {
            vid = next.vid
            onEpisodeChanged(next)
        }
        pendingNextVid = ""
    }

    // 6) 每 5 秒采样一次进度（SAMPLE 意图）
    LaunchedEffect(controller, vid) {
        val activeController = controller ?: return@LaunchedEffect
        while (isActive) {
            delay(5_000)
            if (activeController.isPlaying && activeController.duration > 0 && activeController.duration != C.TIME_UNSET) {
                persistProgress.value(activeController.currentPosition / 1000.0, activeController.duration / 1000.0, PlaybackIntent.SAMPLE)
            }
        }
    }

    val closePlayer = {
        controller?.let { activeController ->
            val durationSec = activeController.duration.takeIf { it != C.TIME_UNSET && it > 0 }?.div(1000.0) ?: 0.0
            persistProgress.value(activeController.currentPosition / 1000.0, durationSec, PlaybackIntent.EXPLICIT)
        }
        onClose()
    }
    BackHandler { closePlayer() }

    val episodes = detail?.episodes ?: emptyList()
    val currentEpisode = episodes.firstOrNull { it.vid == vid }
    val nextEpisode = remember(episodes, vid, autoNext) { PlaybackRules.pickNextEpisode(episodes, vid, autoNext) }
    val previousEpisode = remember(episodes, vid) { PlaybackRules.pickPreviousEpisode(episodes, vid) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
    ) {
        // 顶栏
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(
                onClick = closePlayer,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .semantics { contentDescription = "返回上一页" },
            ) {
                Text(stringResource(R.string.action_back))
            }
            Spacer(Modifier.width(4.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = seriesTitle.ifBlank { stringResource(R.string.player_title_fallback) },
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                )
                val episodeLabel = currentEpisode?.let { episode ->
                    val index = if (episode.vidIndex > 0) episode.vidIndex else 0
                    stringResource(R.string.player_episode_meta, index, episode.title.ifBlank { episode.vid })
                } ?: stringResource(R.string.player_loading_detail)
                Text(
                    text = "$episodeLabel · $statusLabel",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                )
            }
        }

        // 播放舞台
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .background(HongGuoColors.StageBlack),
            contentAlignment = Alignment.Center,
        ) {
            val error = playError
            when {
                connection is PlaybackControllerState.Failed -> Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.padding(24.dp),
                ) {
                    Text(
                        text = stringResource(R.string.player_session_failed, connection.errorType),
                        color = Color.White,
                        style = MaterialTheme.typography.bodyLarge,
                    )
                    Button(onClick = { controllerRetryToken += 1 }) {
                        Text(stringResource(R.string.action_retry))
                    }
                }

                controller == null -> Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    CircularProgressIndicator(color = HongGuoColors.Accent)
                    Text(stringResource(R.string.player_connecting_session), color = Color.White, style = MaterialTheme.typography.bodyMedium)
                }

                error != null -> Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.padding(24.dp),
                ) {
                    Text(text = error, color = Color.White, style = MaterialTheme.typography.bodyLarge)
                    Button(
                        onClick = { reloadToken += 1 },
                        modifier = Modifier.heightIn(min = 48.dp),
                    ) {
                        Text(stringResource(R.string.action_retry))
                    }
                }

                playInfo == null -> Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    CircularProgressIndicator(color = HongGuoColors.Accent)
                    Text(
                        text = stringResource(R.string.player_loading_stream),
                        color = Color.White,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    if (detailFailed) {
                        Text(
                            text = stringResource(R.string.player_loading_detail),
                            color = HongGuoColors.TextSecondaryDark,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }

                else -> AndroidView(
                    factory = { ctx ->
                        PlayerView(ctx).apply {
                            layoutParams = ViewGroup.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT,
                            )
                            useController = true
                            player = controller
                        }
                    },
                    update = { view -> view.player = controller },
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }

        // 控制条（触控目标 >= 48dp）
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedButton(
                onClick = {
                    previousEpisode?.let { episode ->
                        controller?.let { persistProgress.value(it.currentPosition / 1000.0, 0.0, PlaybackIntent.EXPLICIT) }
                        vid = episode.vid
                        onEpisodeChanged(episode)
                    }
                },
                enabled = previousEpisode != null && controller != null,
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp)
                    .semantics { contentDescription = "播放上一集" },
            ) {
                Text(stringResource(R.string.player_prev))
            }
            Button(
                onClick = {
                    controller?.let { if (it.isPlaying) it.pause() else it.play() }
                },
                enabled = controller != null,
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp)
                    .semantics { contentDescription = if (isPlaying) "暂停播放" else "开始播放" },
            ) {
                Text(stringResource(if (isPlaying) R.string.player_pause else R.string.player_play))
            }
            OutlinedButton(
                onClick = {
                    nextEpisode?.let { episode ->
                        controller?.let { persistProgress.value(it.currentPosition / 1000.0, 0.0, PlaybackIntent.EXPLICIT) }
                        vid = episode.vid
                        onEpisodeChanged(episode)
                    }
                },
                enabled = nextEpisode != null && controller != null,
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp)
                    .semantics { contentDescription = "播放下一集" },
            ) {
                Text(stringResource(R.string.player_next))
            }
        }

        Text(
            text = stringResource(R.string.player_background_note),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
        )
    }
}
