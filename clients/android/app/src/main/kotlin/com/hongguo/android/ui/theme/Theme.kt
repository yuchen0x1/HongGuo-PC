package com.hongguo.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/**
 * RED CINEMA 品牌色 token（与 DESIGN.md 对齐），映射到 Material3 配色方案。
 * 浅色：浅暖灰画布 + 白色内容面，珊瑚红只用于选择与主要动作；
 * 深色：深炭画布 + 深空玻璃面，强调色提亮以保证对比度。
 */
object HongGuoColors {
    // 品牌与状态
    val Accent = Color(0xFFC8383D)
    val AccentHover = Color(0xFFAE2B31)
    val AccentOnDark = Color(0xFFE0555A)
    val Selection = Color(0xFFFAE9E7)
    val Success = Color(0xFF33745C)
    val Danger = Color(0xFFBA3438)

    // 浅色
    val CanvasLight = Color(0xFFFAF9F7)
    val SurfaceLight = Color(0xFFFFFFFF)
    val SidebarLight = Color(0xFFF0EEEB)
    val TextPrimaryLight = Color(0xFF252523)
    val TextSecondaryLight = Color(0xFF686661)
    val TextMutedLight = Color(0xFF77736C)
    val BorderLight = Color(0xFFE4E1DC)

    // 深色
    val CanvasDark = Color(0xFF121110)
    val SurfaceDark = Color(0xFF1D1B19)
    val SidebarDark = Color(0xFF181615)
    val TextPrimaryDark = Color(0xFFF5F2EE)
    val TextSecondaryDark = Color(0xFFB9B3AB)
    val BorderDark = Color(0xFF34302C)

    // 播放舞台
    val StageBlack = Color(0xFF0B0A0A)
}

private val LightColors = lightColorScheme(
    primary = HongGuoColors.Accent,
    onPrimary = Color.White,
    primaryContainer = HongGuoColors.Selection,
    onPrimaryContainer = HongGuoColors.TextPrimaryLight,
    secondary = HongGuoColors.TextSecondaryLight,
    onSecondary = Color.White,
    secondaryContainer = HongGuoColors.SidebarLight,
    onSecondaryContainer = HongGuoColors.TextPrimaryLight,
    background = HongGuoColors.CanvasLight,
    onBackground = HongGuoColors.TextPrimaryLight,
    surface = HongGuoColors.SurfaceLight,
    onSurface = HongGuoColors.TextPrimaryLight,
    surfaceVariant = HongGuoColors.SidebarLight,
    onSurfaceVariant = HongGuoColors.TextSecondaryLight,
    outline = HongGuoColors.BorderLight,
    outlineVariant = HongGuoColors.BorderLight,
    error = HongGuoColors.Danger,
    onError = Color.White,
)

private val DarkColors = darkColorScheme(
    primary = HongGuoColors.AccentOnDark,
    onPrimary = Color(0xFF2A0A0C),
    primaryContainer = Color(0xFF4A1518),
    onPrimaryContainer = Color(0xFFFFDAD8),
    secondary = HongGuoColors.TextSecondaryDark,
    onSecondary = Color(0xFF1D1B19),
    secondaryContainer = HongGuoColors.SidebarDark,
    onSecondaryContainer = HongGuoColors.TextPrimaryDark,
    background = HongGuoColors.CanvasDark,
    onBackground = HongGuoColors.TextPrimaryDark,
    surface = HongGuoColors.SurfaceDark,
    onSurface = HongGuoColors.TextPrimaryDark,
    surfaceVariant = HongGuoColors.SidebarDark,
    onSurfaceVariant = HongGuoColors.TextSecondaryDark,
    outline = HongGuoColors.BorderDark,
    outlineVariant = HongGuoColors.BorderDark,
    error = Color(0xFFFF8A83),
    onError = Color(0xFF3B0A0A),
)

@Composable
fun HongGuoTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColors else LightColors,
        content = content,
    )
}
