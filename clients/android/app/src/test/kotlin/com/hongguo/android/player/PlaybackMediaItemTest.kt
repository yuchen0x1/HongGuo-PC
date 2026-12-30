package com.hongguo.android.player

import com.hongguo.core.Episode
import com.hongguo.core.PlaybackIntent
import com.hongguo.core.PlaybackProgress
import com.hongguo.android.playback.PlaybackIdentity
import com.hongguo.android.playback.isPlaybackIdentityValid
import org.junit.Assert.assertEquals
import org.junit.Test

class PlaybackMediaItemTest {

    @Test
    fun mediaItemCarriesStableEpisodeIdentityAndSafeDisplayMetadata() {
        val episode = Episode(seriesId = "series-7", vid = "episode-12", vidIndex = 12, title = "雨夜来信")

        val metadata = playbackMediaMetadata(
            seriesId = "series-7",
            seriesTitle = "长夜有光",
            episode = episode,
            vid = "episode-12",
        )

        assertEquals("series-7:episode-12", metadata.mediaId)
        assertEquals("series-7", metadata.seriesId)
        assertEquals("episode-12", metadata.vid)
        assertEquals(12, metadata.vidIndex)
        assertEquals("长夜有光", metadata.title)
        assertEquals("雨夜来信", metadata.subtitle)
        assertEquals("红果短剧", metadata.artist)
    }

    @Test
    fun missingTitleFallsBackWithoutExposingMediaUrlAsMetadata() {
        val metadata = playbackMediaMetadata("s", "", null, "v-1")

        assertEquals("红果短剧", metadata.title)
        assertEquals("第 v-1 集", metadata.subtitle)
        assertEquals("红果短剧", metadata.artist)
    }

    @Test
    fun playbackStartsAtSavedPositionClampedToKnownDuration() {
        val progress = PlaybackProgress(
            seriesId = "series-7",
            vid = "episode-12",
            positionSec = 42.37,
            durationSec = 90.0,
            intent = PlaybackIntent.SAMPLE,
        )

        assertEquals(42_400L, playbackStartPositionMs(progress, 90.0))
        assertEquals(89_000L, playbackStartPositionMs(progress.copy(positionSec = 120.0), 90.0))
    }

    @Test
    fun completedEpisodeStartsAtBeginning() {
        val progress = PlaybackProgress(
            seriesId = "series-7",
            vid = "episode-12",
            positionSec = 89.0,
            durationSec = 90.0,
            completed = true,
            intent = PlaybackIntent.EXPLICIT,
        )

        assertEquals(0L, playbackStartPositionMs(progress, 90.0))
    }

    @Test
    fun stalePlayerItemCannotWriteProgressForNewEpisode() {
        assertEquals(true, isProgressForActiveMediaItem("series-7:episode-12", "series-7", "episode-12"))
        assertEquals(false, isProgressForActiveMediaItem("series-7:episode-11", "series-7", "episode-12"))
        assertEquals(false, isProgressForActiveMediaItem(null, "series-7", "episode-12"))
    }

    @Test
    fun playbackWaitsForSeriesDetailBeforePreparingMediaItem() {
        assertEquals(false, shouldPreparePlayback(hasSource = true, detailResolved = false))
        assertEquals(false, shouldPreparePlayback(hasSource = false, detailResolved = true))
        assertEquals(true, shouldPreparePlayback(hasSource = true, detailResolved = true))
    }

    @Test
    fun serviceAcceptsOnlyMetadataIdentityMatchingMediaId() {
        assertEquals(true, isPlaybackIdentityValid("series-7:episode-12", PlaybackIdentity("series-7", "episode-12", 12)))
        assertEquals(false, isPlaybackIdentityValid("series-7:episode-11", PlaybackIdentity("series-7", "episode-12", 12)))
        assertEquals(false, isPlaybackIdentityValid("series-7:episode-12", PlaybackIdentity("series-7", "episode-12", -1)))
    }
}
