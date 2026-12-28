package com.hongguo.tv

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.darkColorScheme

/**
 * 电视端主题：10 英尺观看距离，深色画布 + 高对比文字 + 珊瑚红强调色。
 * 与手机端 Theme.kt 共享同一套 RED CINEMA 品牌色语义，但组件体系使用 Compose for TV（androidx.tv.material3）。
 */
object TvColors {
    val Canvas = Color(0xFF0F0D0C)
    val Surface = Color(0xFF1D1B19)
    val SurfaceVariant = Color(0xFF2A2623)
    val Accent = Color(0xFFE0555A)
    val AccentDeep = Color(0xFFC8383D)
    val FocusRing = Color(0xFFFFD7D5)
    val TextPrimary = Color(0xFFF5F2EE)
    val TextSecondary = Color(0xFFB9B3AB)
    val Danger = Color(0xFFFF8A83)
    val StageBlack = Color(0xFF050505)
}

private val TvColorScheme = darkColorScheme(
    primary = TvColors.Accent,
    onPrimary = Color(0xFF2A0A0C),
    primaryContainer = Color(0xFF4A1518),
    onPrimaryContainer = Color(0xFFFFDAD8),
    secondary = TvColors.TextSecondary,
    onSecondary = Color(0xFF1D1B19),
    secondaryContainer = TvColors.SurfaceVariant,
    onSecondaryContainer = TvColors.TextPrimary,
    background = TvColors.Canvas,
    onBackground = TvColors.TextPrimary,
    surface = TvColors.Surface,
    onSurface = TvColors.TextPrimary,
    surfaceVariant = TvColors.SurfaceVariant,
    onSurfaceVariant = TvColors.TextSecondary,
    border = TvColors.FocusRing,
    error = TvColors.Danger,
    onError = Color(0xFF3B0A0A),
)

@Composable
fun HongGuoTvTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = TvColorScheme,
        content = content,
    )
}
