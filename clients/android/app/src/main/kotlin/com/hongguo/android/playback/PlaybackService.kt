package com.hongguo.android.playback

import android.app.PendingIntent
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.hongguo.android.MainActivity
import com.hongguo.android.R

/**
 * Media3 后台播放服务（MediaSessionService）。
 *
 * - 提供 MediaSession + ExoPlayer，配合系统媒体控制与媒体通知；
 * - Manifest 中声明 `android:foregroundServiceType="mediaPlayback"` 与
 *   `FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_MEDIA_PLAYBACK` / `WAKE_LOCK` 权限；
 * - 媒体通知渠道由 DefaultMediaNotificationProvider 创建（渠道 id/名称见下方常量与 strings.xml）；
 * - Android 13+ 需用户授予 POST_NOTIFICATIONS 才能看到媒体通知（MainActivity 启动时请求）；
 * - onTaskRemoved：仍在播放时保持会话继续后台播放（可由通知控制），否则停止服务；
 * - 本类只负责播放会话与系统集成；界面播放器可在后续阶段改为 MediaController 连接本服务，
 *   当前 PlayerScreen 使用独立 ExoPlayer 实例（源码脚手架阶段的已知差距，见 README）。
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {

    private var mediaSession: MediaSession? = null

    override fun onCreate() {
        super.onCreate()

        val player = ExoPlayer.Builder(this)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                    .build(),
                /* handleAudioFocus = */ true,
            )
            .setHandleAudioBecomingNoisy(true)
            .build()

        val notificationProvider = DefaultMediaNotificationProvider.Builder(this)
            .setChannelId(CHANNEL_ID)
            .setChannelName(R.string.playback_channel_name)
            .build()
        notificationProvider.setSmallIcon(R.drawable.ic_stat_hongguo)
        setMediaNotificationProvider(notificationProvider)

        mediaSession = MediaSession.Builder(this, player)
            .setId(SESSION_ID)
            .setSessionActivity(openAppPendingIntent())
            .build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = mediaSession

    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = mediaSession?.player
        val hasPlayableMedia = player != null && player.mediaItemCount > 0
        // 仍在播放：保持前台会话（后台播放由 MediaSessionService 维持）；
        // 已暂停/无媒体：释放会话并停止服务，避免无意义的前台常驻。
        if (player == null || !player.playWhenReady || !hasPlayableMedia) {
            stopSelf()
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        mediaSession?.let { session ->
            session.player.release()
            session.release()
        }
        mediaSession = null
        super.onDestroy()
    }

    private fun openAppPendingIntent(): PendingIntent {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        return PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    companion object {
        const val CHANNEL_ID = "hongguo_playback"
        const val SESSION_ID = "hongguo-mobile"
    }
}
