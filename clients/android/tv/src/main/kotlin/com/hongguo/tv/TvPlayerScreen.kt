package com.hongguo.tv

import android.view.ViewGroup
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import androidx.tv.material3.Text
import com.hongguo.core.Episode
import com.hongguo.core.PlaybackRules
import com.hongguo.tv.data.TvRepository
import com.hongguo.tv.data.TvResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val SEEK_STEP_MS = 10_000L

/**
 * 电视端播放页（Media3 ExoPlayer + PlayerView，方向键控制）。
 *
 * 遥控器键位（整页 Box 持有焦点并统一处理按键，PlayerView 不启用内置控制器）：
 * - 方向键左/右：后退/前进 10 秒；
 * - 确认键（DPAD_CENTER / Enter）：播放/暂停；出错时重试当前分集；
 * - 方向键上/下：上一集 / 下一集（按 vidIndex 排序，使用 pickNextEpisode）；
 * - 返回键：退出播放页。
 *
 * 说明：当前使用独立 ExoPlayer 实例（不接 MediaSessionService）；电视端音频焦点与后台策略在真机验证后再定。
 */
@Composable
fun TvPlayerScreen(
    seriesId: String,
    initialVid: String,
    seriesTitle: String,
    repository: TvRepository,
    onClose: () -> Unit,
) {
    val context = LocalContext.current
    var vid by remember(seriesId) { mutableStateOf(initialVid) }
    var reloadToken by remember { mutableIntStateOf(0) }
    var episodes by remember(seriesId) { mutableStateOf<List<Episode>>(emptyList()) }
    var streamUrl by remember(seriesId, vid, reloadToken) { mutableStateOf("") }
    var errorText by remember(seriesId, vid, reloadToken) { mutableStateOf("") }
    var statusText by remember { mutableStateOf(context.getString(R.string.tv_player_loading)) }

    val exoPlayer = remember { ExoPlayer.Builder(context).build() }
    val currentVid = rememberUpdatedState(vid)
    val currentEpisodes = rememberUpdatedState(episodes)
    val focusRequester = remember { FocusRequester() }

    // 1) 分集列表（用于上一集/下一集与自动连播）；失败不阻塞当前分集播放。
    LaunchedEffect(seriesId, reloadToken) {
        when (val result = withContext(Dispatchers.IO) { repository.series(seriesId) }) {
            is TvResult.Ok -> episodes = PlaybackRules.sortEpisodes(result.data.episodes)
            is TvResult.Err -> Unit
        }
    }

    // 2) 获取播放地址（地址不写日志、不落盘）
    LaunchedEffect(seriesId, vid, reloadToken) {
        streamUrl = ""
        errorText = ""
        statusText = context.getString(R.string.tv_player_loading)
        when (val result = withContext(Dispatchers.IO) { repository.play(seriesId, vid) }) {
            is TvResult.Ok -> {
                val url = result.data.sources.firstOrNull().orEmpty()
                if (url.isBlank()) {
                    errorText = context.getString(R.string.tv_player_error, "EMPTY_SOURCE")
                } else {
                    streamUrl = url
                }
            }

            is TvResult.Err -> errorText = context.getString(R.string.tv_player_error, "${result.message}（${result.code}）")
        }
    }

    // 3) 地址就绪 -> 设置媒体项并开始播放
    LaunchedEffect(streamUrl) {
        if (streamUrl.isEmpty()) return@LaunchedEffect
        exoPlayer.setMediaItem(MediaItem.fromUri(streamUrl))
        exoPlayer.prepare()
        exoPlayer.playWhenReady = true
    }

    // 4) 播放状态监听
    DisposableEffect(exoPlayer) {
        val listener = object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                statusText = when (playbackState) {
                    Player.STATE_IDLE -> context.getString(R.string.tv_player_paused)
                    Player.STATE_BUFFERING -> context.getString(R.string.tv_player_buffering)
                    Player.STATE_READY -> if (exoPlayer.playWhenReady) {
                        context.getString(R.string.tv_player_playing)
                    } else {
                        context.getString(R.string.tv_player_paused)
                    }

                    Player.STATE_ENDED -> context.getString(R.string.tv_player_ended)
                    else -> ""
                }
                if (playbackState == Player.STATE_ENDED) {
                    // 自动连播下一集
                    val next = PlaybackRules.pickNextEpisode(currentEpisodes.value, currentVid.value, autoNext = true)
                    if (next != null) {
                        vid = next.vid
                    } else {
                        statusText = context.getString(R.string.tv_player_no_next)
                    }
                }
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying) {
                    statusText = context.getString(R.string.tv_player_playing)
                } else if (exoPlayer.playbackState != Player.STATE_ENDED && exoPlayer.playbackState != Player.STATE_BUFFERING) {
                    statusText = context.getString(R.string.tv_player_paused)
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                errorText = context.getString(R.string.tv_player_error, error.errorCodeName)
            }
        }
        exoPlayer.addListener(listener)
        onDispose { exoPlayer.removeListener(listener) }
    }

    // 5) 释放播放器
    DisposableEffect(exoPlayer) {
        onDispose { exoPlayer.release() }
    }

    // 6) 进入页面即请求焦点，保证方向键事件到达本页面
    LaunchedEffect(Unit) {
        runCatching { focusRequester.requestFocus() }
    }

    BackHandler { onClose() }

    val currentEpisode = episodes.firstOrNull { it.vid == vid }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .focusRequester(focusRequester)
            .focusable()
            .onKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onKeyEvent false
                val isConfirm = event.key == Key.DirectionCenter || event.key == Key.Enter || event.key == Key.NumPadEnter
                if (errorText.isNotEmpty()) {
                    // 出错态：确认键重试，其余按键不消费
                    if (isConfirm) {
                        reloadToken += 1
                        true
                    } else {
                        false
                    }
                } else {
                    when {
                        isConfirm -> {
                            if (exoPlayer.isPlaying) exoPlayer.pause() else exoPlayer.play()
                            true
                        }

                        event.key == Key.DirectionLeft -> {
                            val target = (exoPlayer.currentPosition - SEEK_STEP_MS).coerceAtLeast(0L)
                            exoPlayer.seekTo(target)
                            true
                        }

                        event.key == Key.DirectionRight -> {
                            val duration = if (exoPlayer.duration != C.TIME_UNSET && exoPlayer.duration > 0) exoPlayer.duration else Long.MAX_VALUE
                            val target = (exoPlayer.currentPosition + SEEK_STEP_MS).coerceAtMost(duration)
                            exoPlayer.seekTo(target)
                            true
                        }

                        event.key == Key.DirectionUp -> {
                            val previous = PlaybackRules.pickPreviousEpisode(currentEpisodes.value, currentVid.value)
                            if (previous != null) {
                                exoPlayer.pause()
                                vid = previous.vid
                            }
                            true
                        }

                        event.key == Key.DirectionDown -> {
                            val next = PlaybackRules.pickNextEpisode(currentEpisodes.value, currentVid.value, autoNext = true)
                            if (next != null) {
                                exoPlayer.pause()
                                vid = next.vid
                            } else {
                                statusText = context.getString(R.string.tv_player_no_next)
                            }
                            true
                        }

                        else -> false
                    }
                }
            },
    ) {
        if (errorText.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .align(Alignment.Center)
                    .padding(48.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                Text(text = errorText, color = TvColors.TextPrimary, fontSize = 26.sp)
                Text(
                    text = stringResource(R.string.tv_retry),
                    color = TvColors.Accent,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        } else {
            AndroidView(
                factory = { ctx ->
                    PlayerView(ctx).apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT,
                        )
                        useController = false
                        player = exoPlayer
                    }
                },
                update = { view -> view.player = exoPlayer },
                modifier = Modifier.fillMaxSize(),
            )
        }

        // 顶部信息条
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(Color(0x99000000))
                .padding(horizontal = 48.dp, vertical = 20.dp),
            horizontalArrangement = Arrangement.spacedBy(20.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = seriesTitle.ifBlank { seriesId },
                color = TvColors.TextPrimary,
                fontSize = 26.sp,
                fontWeight = FontWeight.Bold,
            )
            if (currentEpisode != null && currentEpisode.vidIndex > 0) {
                Text(
                    text = stringResource(R.string.tv_player_status_prefix, currentEpisode.vidIndex),
                    color = TvColors.Accent,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            Text(text = statusText, color = TvColors.TextSecondary, fontSize = 20.sp)
        }

        // 底部按键提示
        Text(
            text = stringResource(R.string.tv_player_hint),
            color = TvColors.TextSecondary,
            fontSize = 18.sp,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(Color(0x99000000))
                .padding(horizontal = 48.dp, vertical = 18.dp),
        )
    }
}
