package com.hongguo.android.playback

import android.app.PendingIntent
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.hongguo.android.data.LibraryStore
import com.hongguo.android.MainActivity
import com.hongguo.android.R
import com.hongguo.core.PlaybackIntent
import com.hongguo.core.PlaybackProgress
import com.hongguo.core.PlaybackRules

/**
 * Media3 后台播放服务（MediaSessionService）。
 *
 * - 提供 MediaSession + ExoPlayer，配合系统媒体控制与媒体通知；
 * - Manifest 中声明 `android:foregroundServiceType="mediaPlayback"` 与
 *   `FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_MEDIA_PLAYBACK` / `WAKE_LOCK` 权限；
 * - 媒体通知渠道由 DefaultMediaNotificationProvider 创建（渠道 id/名称见下方常量与 strings.xml）；
 * - Android 13+ 需用户授予 POST_NOTIFICATIONS 才能看到媒体通知（MainActivity 启动时请求）；
 * - onTaskRemoved：仍在播放时保持会话继续后台播放（可由通知控制），否则停止服务；
 * - PlayerScreen 通过 MediaController 连接此会话；应用界面、系统通知、锁屏与耳机媒体键
 *   因此控制同一个 ExoPlayer，而不是并行创建第二台播放器。
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {

    private var mediaSession: MediaSession? = null
    private lateinit var libraryStore: LibraryStore
    private var playerListener: Player.Listener? = null
    private val progressHandler = Handler(Looper.getMainLooper())
    private val progressSampler = object : Runnable {
        override fun run() {
            persistCurrentProgress(PlaybackIntent.SAMPLE)
            progressHandler.postDelayed(this, PROGRESS_SAMPLE_INTERVAL_MS)
        }
    }

    override fun onCreate() {
        super.onCreate()
        libraryStore = LibraryStore.shared(this)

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

        val progressListener = object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (!isPlaying && !player.playWhenReady) persistCurrentProgress(PlaybackIntent.EXPLICIT)
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_ENDED) persistCurrentProgress(PlaybackIntent.EXPLICIT)
            }
        }
        playerListener = progressListener
        player.addListener(progressListener)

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
        progressHandler.postDelayed(progressSampler, PROGRESS_SAMPLE_INTERVAL_MS)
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
        progressHandler.removeCallbacks(progressSampler)
        persistCurrentProgress(PlaybackIntent.EXPLICIT)
        mediaSession?.let { session ->
            playerListener?.let(session.player::removeListener)
            session.player.release()
            session.release()
        }
        mediaSession = null
        super.onDestroy()
    }

    private fun persistCurrentProgress(intent: PlaybackIntent) {
        val player = mediaSession?.player ?: return
        val item: MediaItem = player.currentMediaItem ?: return
        val metadata = item.mediaMetadata
        val extras = metadata.extras ?: return
        val seriesId = extras.getString(PlaybackIdentityKeys.SERIES_ID).orEmpty()
        val vid = extras.getString(PlaybackIdentityKeys.VID).orEmpty()
        val vidIndex = extras.getInt(PlaybackIdentityKeys.VID_INDEX, -1)
        val identity = PlaybackIdentity(seriesId, vid, vidIndex)
        if (!isPlaybackIdentityValid(item.mediaId, identity)) return
        if (intent == PlaybackIntent.SAMPLE && !player.isPlaying) return

        val durationMs = player.duration
        val durationSec = if (durationMs != C.TIME_UNSET && durationMs > 0) durationMs / 1_000.0 else 0.0
        val positionSec = player.currentPosition.coerceAtLeast(0L) / 1_000.0
        val safeDuration = if (durationSec.isFinite() && durationSec > 0.0) durationSec else 0.0
        val safePosition = if (positionSec.isFinite()) positionSec else 0.0
        libraryStore.recordProgress(
            PlaybackProgress(
                seriesId = seriesId,
                vid = vid,
                vidIndex = vidIndex,
                positionSec = safePosition,
                durationSec = safeDuration,
                completed = player.playbackState == Player.STATE_ENDED || PlaybackRules.isCompleted(safePosition, safeDuration),
                intent = intent,
                resetGeneration = 0,
                updatedAt = System.currentTimeMillis(),
                updatedBy = "android",
            ),
        )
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
        const val PROGRESS_SAMPLE_INTERVAL_MS = 5_000L
    }
}
