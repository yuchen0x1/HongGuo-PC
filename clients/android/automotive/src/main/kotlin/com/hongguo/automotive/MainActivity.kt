package com.hongguo.automotive

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

private val AutomotiveColors = darkColorScheme(
    primary = Color(0xFFE0555A),
    onPrimary = Color(0xFF2A0A0C),
    background = Color(0xFF0F0D0C),
    onBackground = Color(0xFFF5F2EE),
    surface = Color(0xFF1D1B19),
    onSurface = Color(0xFFF5F2EE),
    surfaceVariant = Color(0xFF2A2623),
    onSurfaceVariant = Color(0xFFB9B3AB),
    error = Color(0xFFFF8A83),
    onError = Color(0xFF3B0A0A),
)

/**
 * Android Automotive OS 极简安全提示页（无视频播放器实现）。
 *
 * - 默认状态（含占位实现）：DrivingPaused -> 只显示「行驶中已暂停视频，请驻车后使用」，不播放任何音视频；
 * - 驻车且未受 UX 限制（需真实 DrivingStateSource 接入后才会出现）：仅显示占位
 *   「驻车视频能力待政策/类别审核接入」，不提供播放器。
 *
 * 本 Activity 未声明车载视频类别；政策/类别/OEM 审核通过前不发布本模块。
 * TODO(policy/ux)：接入平台车辆状态与 UX Restrictions 回调替换占位轮询；状态切换到受限时立即暂停（未来播放器）。
 */
class MainActivity : ComponentActivity() {

    private val drivingStateSource: DrivingStateSource = PlaceholderDrivingStateSource()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme(colorScheme = AutomotiveColors) {
                AutomotiveSafetyApp(drivingStateSource)
            }
        }
    }
}

@Composable
private fun AutomotiveSafetyApp(source: DrivingStateSource) {
    var drivingState by remember { mutableStateOf(source.currentDrivingState()) }
    var uxRestricted by remember { mutableStateOf(source.isUxRestricted()) }

    // 占位轮询：真实实现应改为平台回调/监听器（见 TODO(policy/ux)）。
    LaunchedEffect(source) {
        while (isActive) {
            val nextState = source.currentDrivingState()
            val nextRestricted = source.isUxRestricted()
            if (AutomotivePolicy.shouldPausePlayback(nextState, nextRestricted)) {
                // 未来接入播放器时：此处必须先暂停播放，且不响应媒体键恢复。
                // 当前模块没有播放器，因此仅更新安全状态。
            }
            drivingState = nextState
            uxRestricted = nextRestricted
            delay(2_000)
        }
    }

    val safety = AutomotivePolicy.describe(drivingState, uxRestricted)
    // 媒体键恢复能力：安全门未通过时恒为 false（见 AutomotivePolicy.canResumeByMediaKey）。
    val mediaKeyResumeAllowed = AutomotivePolicy.canResumeByMediaKey(drivingState, uxRestricted)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 48.dp, vertical = 40.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Column(
            modifier = Modifier.widthIn(max = 760.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            when (safety) {
                SafetyUiState.DrivingPaused -> {
                    Text(
                        text = stringResource(R.string.driving_paused_title),
                        color = MaterialTheme.colorScheme.error,
                        fontSize = 34.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = stringResource(R.string.driving_paused_body),
                        color = MaterialTheme.colorScheme.onBackground,
                        fontSize = 26.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = stringResource(R.string.driving_paused_detail),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        fontSize = 20.sp,
                        lineHeight = 30.sp,
                    )
                }

                SafetyUiState.ParkedPlaceholder -> {
                    Text(
                        text = stringResource(R.string.parked_title),
                        color = MaterialTheme.colorScheme.primary,
                        fontSize = 34.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = stringResource(R.string.parked_placeholder_message),
                        color = MaterialTheme.colorScheme.onBackground,
                        fontSize = 26.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = stringResource(R.string.parked_placeholder_detail),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        fontSize = 20.sp,
                        lineHeight = 30.sp,
                    )
                }
            }

            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = stringResource(R.string.automotive_policy_note),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontSize = 16.sp,
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                text = "安全门：parkingAllowed=${AutomotivePolicy.parkingAllowed(drivingState, uxRestricted)} · " +
                    "mediaKeyResume=$mediaKeyResumeAllowed · " +
                    "restricted=$uxRestricted",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontSize = 14.sp,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}
