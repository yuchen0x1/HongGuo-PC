package com.hongguo.tv

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.hongguo.core.Episode
import com.hongguo.core.Series
import com.hongguo.tv.data.TvRepository

/**
 * Android TV / Google TV / Fire TV 主 Activity（10 英尺界面，独立于手机端布局）。
 *
 * 路由状态全部 rememberSaveable：
 * - 正在播放：playingSeriesId / playingVid / playingSeriesTitle；
 * - 最后焦点 id：focusMemory（焦点的 rememberSaveable 记忆），在首页/详情/播放之间往返后恢复焦点。
 */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            HongGuoTvTheme {
                TvApp()
            }
        }
    }
}

@Composable
private fun TvApp() {
    val context = LocalContext.current
    val repository: TvRepository = remember { TvRepository(BuildConfig.HONGGUO_API_BASE) }

    var playingSeriesId by rememberSaveable { mutableStateOf("") }
    var playingVid by rememberSaveable { mutableStateOf("") }
    var playingTitle by rememberSaveable { mutableStateOf("") }
    var focusMemory by rememberSaveable { mutableStateOf("") }

    val startPlay: (Series, Episode) -> Unit = { series, episode ->
        playingSeriesId = series.seriesId
        playingVid = episode.vid
        playingTitle = series.title
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(TvColors.Canvas),
    ) {
        if (playingSeriesId.isNotEmpty()) {
            TvPlayerScreen(
                seriesId = playingSeriesId,
                initialVid = playingVid,
                seriesTitle = playingTitle,
                repository = repository,
                onClose = {
                    playingSeriesId = ""
                    playingVid = ""
                },
            )
        } else {
            TvHomeScreen(
                repository = repository,
                lastFocusId = focusMemory,
                onFocusIdChanged = { id -> focusMemory = id },
                onPlay = startPlay,
            )
        }
    }
}
