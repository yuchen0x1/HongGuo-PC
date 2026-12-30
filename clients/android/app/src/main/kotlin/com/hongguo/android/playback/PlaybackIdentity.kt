package com.hongguo.android.playback

/** Non-secret identity carried in MediaItem metadata so the service can persist background progress. */
internal data class PlaybackIdentity(
    val seriesId: String,
    val vid: String,
    val vidIndex: Int,
)

internal fun isPlaybackIdentityValid(mediaId: String?, identity: PlaybackIdentity?): Boolean {
    if (identity == null) return false
    return identity.seriesId.isNotBlank() &&
        identity.vid.isNotBlank() &&
        identity.vidIndex >= 0 &&
        mediaId == "${identity.seriesId}:${identity.vid}"
}

internal object PlaybackIdentityKeys {
    const val SERIES_ID = "com.hongguo.android.playback.SERIES_ID"
    const val VID = "com.hongguo.android.playback.VID"
    const val VID_INDEX = "com.hongguo.android.playback.VID_INDEX"
}
