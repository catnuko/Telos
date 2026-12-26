package ai.telos.mobile

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import ai.telos.mobile.core.TelosNoticeBridge
import ai.telos.mobile.core.TelosNotices
import ai.telos.mobile.core.MainTab
import ai.telos.mobile.core.TelosStore
import ai.telos.mobile.core.ToastBanner
import ai.telos.mobile.ui.chat.ChatTabScreen
import ai.telos.mobile.ui.chat.ParallelWorkspaceMenuView
import ai.telos.mobile.ui.connect.PasscodeUnlockDialog
import ai.telos.mobile.ui.goals.GoalsTabScreen
import ai.telos.mobile.ui.spaces.SpacesTabScreen
import ai.telos.mobile.ui.settings.SettingsTabScreen
import ai.telos.mobile.ui.theme.LocalTelosColors
import ai.telos.mobile.ui.theme.TelosColors
import ai.telos.mobile.ui.theme.TelosTheme
import ai.telos.mobile.ui.theme.telosGlassCapsule
import ai.telos.mobile.ui.theme.telosGlassCard
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

class MainActivity : ComponentActivity() {
    private lateinit var store: TelosStore

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        store = TelosStore(applicationContext)
        TelosNotices.attach(applicationContext, store)
        handleIncomingIntent(intent)

        setContent {
            TelosTheme {
                TelosRootContainer(store = store)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIncomingIntent(intent)
    }

    private fun handleIncomingIntent(intent: Intent?) {
        TelosNotices.handleIntent(intent)
        val raw = intent?.dataString?.trim().orEmpty()
        if (raw.isNotEmpty() && raw.lowercase().startsWith("telos://")) {
            store.scope.launch {
                val err = store.connectWithScanOrInput(raw)
                if (err != null) store.showToast("error", err)
            }
        }
    }

    override fun onStart() {
        super.onStart()
        TelosNotices.setForeground(true)
    }

    override fun onStop() {
        TelosNotices.setForeground(false)
        super.onStop()
    }

    override fun onDestroy() {
        store.destroy()
        super.onDestroy()
    }
}

@Composable
private fun TelosRootContainer(store: TelosStore) {
    val tc = LocalTelosColors.current
    val scope = rememberCoroutineScope()
    val lifecycleOwner = LocalLifecycleOwner.current

    // 通知桥：负责前后台切换、状态变化时重算未读、补发通知与跳转（对应 iOS TelosMobileApp 的 onChange/onChange(scenePhase)）。
    TelosNoticeBridge(store = store)

    // authLocked 解除后补一次通知跳转（对应 iOS onChange(of: authLocked)）。
    LaunchedEffect(store.authLocked) {
        if (!store.authLocked) TelosNotices.route()
    }

    DisposableEffect(lifecycleOwner) {
        val obs = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                scope.launch { store.onAppBecameActive() }
            }
        }
        lifecycleOwner.lifecycle.addObserver(obs)
        onDispose { lifecycleOwner.lifecycle.removeObserver(obs) }
    }

    LaunchedEffect(store.selectedTab, store.activeSessionId, store.isPaired) {
        if (!store.isPaired && store.selectedTab == MainTab.CHAT) {
            val id = store.mainSession?.id
            if (id != null && id == store.activeSession?.id) {
                while (true) {
                    kotlinx.coroutines.delay(60_000)
                    if (lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
                        runCatching { store.standalone.checkFollowUps(id) {
                            !store.isPaired && store.activeRunningRun == null && store.activeSession?.id == id &&
                                lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
                        } }
                    }
                }
            }
        }
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(tc.bg)
    ) {
        val screenWidthDp = maxWidth
        val menuWidthDp = (screenWidthDp * 0.80f).coerceIn(276.dp, 332.dp)
        val density = LocalDensity.current
        val menuWidthPx = with(density) { menuWidthDp.toPx() }

        val visibleMenuPx = remember { Animatable(0f) }

        LaunchedEffect(store.showSessionDrawer, menuWidthPx) {
            val target = if (store.showSessionDrawer) menuWidthPx else 0f
            visibleMenuPx.animateTo(
                targetValue = target,
                animationSpec = spring(dampingRatio = 0.88f, stiffness = Spring.StiffnessMediumLow)
            )
        }

        val progress = if (menuWidthPx > 0f) (visibleMenuPx.value / menuWidthPx).coerceIn(0f, 1f) else 0f
        val cardRadius = (32f * progress).dp
        val panEnabled = (store.selectedTab == MainTab.CHAT || store.showSessionDrawer) &&
            !store.showAssistantProfileSheet &&
            !store.showLiveBrowserSheet &&
            !store.authLocked

        fun closeMenu() {
            store.showSessionDrawer = false
            scope.launch {
                visibleMenuPx.animateTo(0f, spring(dampingRatio = 0.88f, stiffness = Spring.StiffnessMediumLow))
            }
        }

        fun openMenu() {
            store.showSessionDrawer = true
            scope.launch {
                visibleMenuPx.animateTo(menuWidthPx, spring(dampingRatio = 0.88f, stiffness = Spring.StiffnessMediumLow))
            }
        }

        // Single Rigid Side-by-Side Horizontal Strip (matching iOS TelosMobileApp.swift 1:1):
        // Left Parallel Menu and Right Main App Card are ALWAYS mounted together and move in lockstep.
        Box(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(panEnabled, menuWidthPx) {
                    if (!panEnabled) return@pointerInput
                    detectHorizontalDragGestures(
                        onHorizontalDrag = { _, dragAmount ->
                            val next = (visibleMenuPx.value + dragAmount).coerceIn(0f, menuWidthPx)
                            scope.launch { visibleMenuPx.snapTo(next) }
                        },
                        onDragEnd = {
                            if (visibleMenuPx.value > menuWidthPx * 0.36f) openMenu() else closeMenu()
                        },
                        onDragCancel = {
                            if (store.showSessionDrawer) openMenu() else closeMenu()
                        }
                    )
                }
        ) {
            // Left Parallel Menu (permanently mounted, positioned right next to Main Card)
            Box(
                modifier = Modifier
                    .width(menuWidthDp)
                    .fillMaxHeight()
                    .offset { IntOffset((visibleMenuPx.value - menuWidthPx).roundToInt(), 0) }
            ) {
                ParallelWorkspaceMenuView(
                    store = store,
                    onReturnToMain = { closeMenu() }
                )
            }

            // Right Main App Card (shifts right in lockstep, rounds corners & casts shadow as menu opens)
            val cardShape = RoundedCornerShape(cardRadius)
            Box(
                modifier = Modifier
                    .width(screenWidthDp)
                    .fillMaxHeight()
                    .offset { IntOffset(visibleMenuPx.value.roundToInt(), 0) }
                    .shadow(elevation = (18f * progress).dp, shape = cardShape, clip = false)
                    .clip(cardShape)
                    .background(tc.bg)
                    .then(
                        if (progress > 0.01f) Modifier.border(1.dp, tc.textPrimary.copy(alpha = 0.18f * progress), cardShape)
                        else Modifier
                    )
            ) {
                Column(modifier = Modifier.fillMaxSize()) {
                    Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                        when (store.selectedTab) {
                            MainTab.CHAT -> ChatTabScreen(store = store, onOpenMenu = { openMenu() })
                            MainTab.GOALS -> GoalsTabScreen(store = store)
                            MainTab.CAPABILITIES -> SpacesTabScreen(store = store)
                            MainTab.SETTINGS -> SettingsTabScreen(store = store)
                        }
                    }

                    // Icon-Only 4-Tab Floating Glass Bottom Bar (NO tab text labels, matching iOS 1:1)
                    IconOnlyGlassBottomBar(
                        selected = store.selectedTab,
                        goalsBadge = store.goalsBadgeCount,
                        chatBadge = TelosNotices.unread.values.sum(),
                        onSelect = { store.selectedTab = it }
                    )
                }

                // Tap peeking main card to slide back
                if (progress > 0.05f) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .clickable(
                                indication = null,
                                interactionSource = remember { MutableInteractionSource() }
                            ) { closeMenu() }
                    )
                }
            }
        }

        // Keep transient feedback below conversation content and above navigation.
        AnimatedVisibility(
            visible = store.toast != null,
            enter = slideInVertically { it } + fadeIn(),
            exit = slideOutVertically { it } + fadeOut(),
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding().imePadding()
                .padding(bottom = 80.dp, start = 16.dp, end = 16.dp)
                .fillMaxWidth()
        ) {
            store.toast?.let { banner ->
                ToastCapsuleOverlay(banner = banner, onDismiss = { store.toast = null })
            }
        }

        if (store.authLocked) {
            PasscodeUnlockDialog(store = store)
        }
    }
}

@Composable
private fun IconOnlyGlassBottomBar(
    selected: MainTab,
    goalsBadge: Int,
    chatBadge: Int,
    onSelect: (MainTab) -> Unit
) {
    val tc = LocalTelosColors.current
    val items: List<Triple<MainTab, ImageVector, ImageVector>> = listOf(
        Triple(MainTab.CHAT, Icons.Outlined.ChatBubbleOutline, Icons.Rounded.ChatBubble),
        Triple(MainTab.GOALS, Icons.Outlined.CheckBox, Icons.Rounded.CheckBox),
        Triple(MainTab.CAPABILITIES, Icons.Outlined.GridView, Icons.Rounded.GridView),
        Triple(MainTab.SETTINGS, Icons.Outlined.Settings, Icons.Rounded.Settings)
    )

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .background(tc.bg.copy(alpha = 0.01f))
            .navigationBarsPadding()
            .padding(horizontal = 24.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(54.dp)
                .telosGlassCapsule(elevation = 6.dp)
                .padding(horizontal = 8.dp),
            horizontalArrangement = Arrangement.SpaceAround,
            verticalAlignment = Alignment.CenterVertically
        ) {
            items.forEach { (tab, outlineIcon, filledIcon) ->
                val isSelected = selected == tab
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .height(42.dp)
                        .clip(CircleShape)
                        .background(if (isSelected) tc.accent.copy(alpha = 0.14f) else Color.Transparent)
                        .clickable(
                            indication = null,
                            interactionSource = remember { MutableInteractionSource() }
                        ) { onSelect(tab) },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = if (isSelected) filledIcon else outlineIcon,
                        contentDescription = when (tab) {
                            MainTab.CHAT -> "聊天"
                            MainTab.GOALS -> "事务"
                            MainTab.CAPABILITIES -> "空间"
                            MainTab.SETTINGS -> "设置"
                        },
                        tint = if (isSelected) tc.accent else tc.textSecondary,
                        modifier = Modifier.size(23.dp)
                    )
                    if ((tab == MainTab.GOALS && goalsBadge > 0) || (tab == MainTab.CHAT && chatBadge > 0)) {
                        val count = if (tab == MainTab.GOALS) goalsBadge else chatBadge
                        Box(
                            modifier = Modifier
                                .align(Alignment.TopCenter)
                                .offset(x = 12.dp, y = 4.dp)
                                .size(16.dp)
                                .clip(CircleShape)
                                .background(TelosColors.StatusRed),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                text = if (count > 9) "9+" else "$count",
                                fontSize = 9.sp,
                                fontWeight = FontWeight.Bold,
                                color = Color.White
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ToastCapsuleOverlay(banner: ToastBanner, onDismiss: () -> Unit) {
    val tc = LocalTelosColors.current
    val (icon, color) = when (banner.level) {
        "error" -> Icons.Rounded.Error to TelosColors.StatusRed
        "warn" -> Icons.Rounded.Warning to TelosColors.StatusOrange
        else -> Icons.Rounded.CheckCircle to TelosColors.StatusGreen
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .telosGlassCard(cornerRadius = 18.dp, tint = color.copy(alpha = 0.15f), elevation = 8.dp)
            .clickable(onClick = onDismiss)
            .padding(horizontal = 16.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Icon(icon, null, tint = color, modifier = Modifier.size(19.dp))
        Text(
            text = banner.text,
            fontSize = 13.sp,
            fontWeight = FontWeight.Medium,
            color = tc.textPrimary,
            maxLines = 4
        )
    }
}
