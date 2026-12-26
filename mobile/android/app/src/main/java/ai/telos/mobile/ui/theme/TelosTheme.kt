package ai.telos.mobile.ui.theme

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// Mist Porcelain (Light) & Ocean Slate (Dark) palettes aligned 1:1 with Telos iOS SwiftUI + Liquid Glass
object TelosColors {
    val AccentBlue = Color(0xFF2B84F0)
    val AccentCyan = Color(0xFF17A2C8)
    val AccentIndigo = Color(0xFF5B63E8)
    val AccentPurple = Color(0xFF8C52E8)
    val StatusGreen = Color(0xFF34C759)
    val StatusOrange = Color(0xFFFF9500)
    val StatusRed = Color(0xFFFF3B30)
    val StatusGray = Color(0xFF8E8E93)

    // Light (Mist Porcelain)
    val LightBg = Color(0xFFF2F5FA)
    val LightSurface = Color(0xFFFFFFFF)
    val LightSurfaceSecondary = Color(0xFFEAF0F8)
    val LightOnSurface = Color(0xFF121826)
    val LightOnSurfaceSecondary = Color(0xFF5E6A7D)
    val LightGlassFill = Color(0xB8FFFFFF)
    val LightGlassRimTop = Color(0xE6FFFFFF)
    val LightGlassRimBottom = Color(0x3894A3B8)

    // Dark (Ocean Slate)
    val DarkBg = Color(0xFF0C121D)
    val DarkSurface = Color(0xFF151E2E)
    val DarkSurfaceSecondary = Color(0xFF1E293D)
    val DarkOnSurface = Color(0xFFF1F5F9)
    val DarkOnSurfaceSecondary = Color(0xFF94A3B8)
    val DarkGlassFill = Color(0xA61C273A)
    val DarkGlassRimTop = Color(0x47FFFFFF)
    val DarkGlassRimBottom = Color(0x18FFFFFF)
}

data class TelosExtendedColors(
    val isDark: Boolean,
    val bg: Color,
    val surface: Color,
    val surfaceSecondary: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val textTertiary: Color,
    val glassFill: Color,
    val glassRimTop: Color,
    val glassRimBottom: Color,
    val accent: Color
)

val LocalTelosColors = staticCompositionLocalOf {
    TelosExtendedColors(
        isDark = false,
        bg = TelosColors.LightBg,
        surface = TelosColors.LightSurface,
        surfaceSecondary = TelosColors.LightSurfaceSecondary,
        textPrimary = TelosColors.LightOnSurface,
        textSecondary = TelosColors.LightOnSurfaceSecondary,
        textTertiary = TelosColors.LightOnSurfaceSecondary.copy(alpha = 0.65f),
        glassFill = TelosColors.LightGlassFill,
        glassRimTop = TelosColors.LightGlassRimTop,
        glassRimBottom = TelosColors.LightGlassRimBottom,
        accent = TelosColors.AccentBlue
    )
}

@Composable
fun TelosTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit
) {
    val ext = if (darkTheme) {
        TelosExtendedColors(
            isDark = true,
            bg = TelosColors.DarkBg,
            surface = TelosColors.DarkSurface,
            surfaceSecondary = TelosColors.DarkSurfaceSecondary,
            textPrimary = TelosColors.DarkOnSurface,
            textSecondary = TelosColors.DarkOnSurfaceSecondary,
            textTertiary = TelosColors.DarkOnSurfaceSecondary.copy(alpha = 0.65f),
            glassFill = TelosColors.DarkGlassFill,
            glassRimTop = TelosColors.DarkGlassRimTop,
            glassRimBottom = TelosColors.DarkGlassRimBottom,
            accent = TelosColors.AccentBlue
        )
    } else {
        TelosExtendedColors(
            isDark = false,
            bg = TelosColors.LightBg,
            surface = TelosColors.LightSurface,
            surfaceSecondary = TelosColors.LightSurfaceSecondary,
            textPrimary = TelosColors.LightOnSurface,
            textSecondary = TelosColors.LightOnSurfaceSecondary,
            textTertiary = TelosColors.LightOnSurfaceSecondary.copy(alpha = 0.65f),
            glassFill = TelosColors.LightGlassFill,
            glassRimTop = TelosColors.LightGlassRimTop,
            glassRimBottom = TelosColors.LightGlassRimBottom,
            accent = TelosColors.AccentBlue
        )
    }

    val colorScheme = if (darkTheme) {
        darkColorScheme(
            primary = TelosColors.AccentBlue,
            secondary = TelosColors.AccentCyan,
            tertiary = TelosColors.AccentIndigo,
            background = TelosColors.DarkBg,
            surface = TelosColors.DarkSurface,
            surfaceVariant = TelosColors.DarkSurfaceSecondary,
            onBackground = TelosColors.DarkOnSurface,
            onSurface = TelosColors.DarkOnSurface,
            onSurfaceVariant = TelosColors.DarkOnSurfaceSecondary
        )
    } else {
        lightColorScheme(
            primary = TelosColors.AccentBlue,
            secondary = TelosColors.AccentCyan,
            tertiary = TelosColors.AccentIndigo,
            background = TelosColors.LightBg,
            surface = TelosColors.LightSurface,
            surfaceVariant = TelosColors.LightSurfaceSecondary,
            onBackground = TelosColors.LightOnSurface,
            onSurface = TelosColors.LightOnSurface,
            onSurfaceVariant = TelosColors.LightOnSurfaceSecondary
        )
    }

    CompositionLocalProvider(LocalTelosColors provides ext) {
        MaterialTheme(
            colorScheme = colorScheme,
            content = content
        )
    }
}

/**
 * Adaptive Luminous Backdrop matching iOS LiquidAmbientBackdrop:
 * subtle top-left cyan glow and lower-right blue/indigo aura for translucent glass depth.
 */
@Composable
fun LiquidAmbientBackdrop(modifier: Modifier = Modifier) {
    val tc = LocalTelosColors.current
    Box(
        modifier = modifier
            .fillMaxSize()
            .background(tc.bg)
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        TelosColors.AccentCyan.copy(alpha = if (tc.isDark) 0.17f else 0.15f),
                        Color.Transparent
                    ),
                    center = Offset(w * 0.16f, h * 0.12f),
                    radius = w * 0.78f
                ),
                radius = w * 0.78f,
                center = Offset(w * 0.16f, h * 0.12f)
            )
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        TelosColors.AccentBlue.copy(alpha = if (tc.isDark) 0.15f else 0.12f),
                        TelosColors.AccentIndigo.copy(alpha = if (tc.isDark) 0.09f else 0.06f),
                        Color.Transparent
                    ),
                    center = Offset(w * 0.84f, h * 0.68f),
                    radius = w * 0.82f
                ),
                radius = w * 0.82f,
                center = Offset(w * 0.84f, h * 0.68f)
            )
        }
    }
}

/**
 * Liquid-Glass inspired translucent surface with specular top-left rim gradient & soft elevation.
 */
fun Modifier.telosGlassSurface(
    shape: Shape,
    tint: Color? = null,
    elevation: Dp = 4.dp
): Modifier = composed {
    val tc = LocalTelosColors.current
    val baseBrush = Brush.verticalGradient(
        colors = listOf(
            tc.glassFill.copy(alpha = if (tc.isDark) 0.76f else 0.86f),
            tc.glassFill.copy(alpha = if (tc.isDark) 0.62f else 0.74f)
        )
    )
    val rimBrush = Brush.linearGradient(
        colors = listOf(tc.glassRimTop, tc.glassRimBottom)
    )
    this
        .shadow(
            elevation = elevation,
            shape = shape,
            ambientColor = Color.Black.copy(alpha = if (tc.isDark) 0.35f else 0.10f),
            spotColor = Color.Black.copy(alpha = if (tc.isDark) 0.40f else 0.12f)
        )
        .clip(shape)
        .background(baseBrush)
        .then(if (tint != null) Modifier.background(tint) else Modifier)
        .border(width = 0.85.dp, brush = rimBrush, shape = shape)
}

fun Modifier.telosGlassCard(
    cornerRadius: Dp = 20.dp,
    tint: Color? = null,
    elevation: Dp = 4.dp
): Modifier = telosGlassSurface(RoundedCornerShape(cornerRadius), tint = tint, elevation = elevation)

fun Modifier.telosGlassCapsule(
    tint: Color? = null,
    elevation: Dp = 3.dp
): Modifier = telosGlassSurface(CircleShape, tint = tint, elevation = elevation)
