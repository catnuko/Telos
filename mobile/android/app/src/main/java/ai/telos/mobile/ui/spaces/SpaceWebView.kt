package ai.telos.mobile.ui.spaces

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.viewinterop.AndroidView
import ai.telos.mobile.core.SpaceBridgeDispatcher
import ai.telos.mobile.core.SpaceHostPolicy
import ai.telos.mobile.core.SpacesController
import ai.telos.mobile.core.TelosJson
import ai.telos.mobile.core.TelosSpaceBundle
import ai.telos.mobile.core.TelosSpaceSummary
import ai.telos.mobile.core.TelosStore
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import java.io.ByteArrayInputStream
import java.util.UUID

// MARK: - Sandboxed HTML document builder (viewport + strict CSP + --telos-* tokens + window.telos bridge)

internal object SpaceDocument {

    private const val STRICT_CSP_META = """
    <meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' data:; style-src 'self' 'unsafe-inline' data:; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';">
    """

    private const val DESIGN_TOKENS_STYLE = """
    <style id="telos-design-tokens">
    :root {
      color-scheme: light dark;
      --telos-bg: #f4f6fa;
      --telos-surface: #ffffff;
      --telos-surface-2: #eef2f7;
      --telos-border: rgba(15, 23, 42, 0.09);
      --telos-text: #0f172a;
      --telos-muted: #64748b;
      --telos-accent: #2563eb;
      --telos-accent-soft: rgba(37, 99, 235, 0.14);
      --telos-green: #16a34a;
      --telos-orange: #ea580c;
      --telos-red: #dc2626;
      --telos-radius: 16px;
      --telos-font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --telos-bg: #0b111a;
        --telos-surface: #141d2b;
        --telos-surface-2: #1c283b;
        --telos-border: rgba(148, 163, 184, 0.16);
        --telos-text: #f1f5f9;
        --telos-muted: #94a3b8;
        --telos-accent: #60a5fa;
        --telos-accent-soft: rgba(96, 165, 250, 0.18);
        --telos-green: #4ade80;
        --telos-orange: #fb923c;
        --telos-red: #f87171;
      }
    }
    *, *::before, *::after { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--telos-bg);
      color: var(--telos-text);
      font-family: var(--telos-font);
      -webkit-font-smoothing: antialiased;
      min-height: 100%;
    }
    body {
      padding-bottom: max(24px, env(safe-area-inset-bottom));
    }
    </style>
    """

    const val PLACEHOLDER_HTML: String =
        "<!doctype html><html><body><div style=\"padding:32px;text-align:center;color:var(--telos-muted);\">正在加载空间内容…</div></body></html>"

    fun metaJson(space: TelosSpaceSummary, isPaired: Boolean): String = buildJsonObject {
        put("id", space.id)
        put("name", space.name)
        put("version", space.version)
        put("updatedAt", space.updatedAt)
        put("dataUpdatedAt", space.dataUpdatedAt)
        if (space.autoRefreshCron != null) {
            put("autoRefreshCron", space.autoRefreshCron)
        } else {
            put("autoRefreshCron", JsonNull)
        }
        put("isPaired", isPaired)
    }.toString()

    fun jsString(value: String): String = JsonPrimitive(value).toString()

    fun escapeForScript(json: String): String = json
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")

    private fun bridgeScript(space: TelosSpaceSummary, isPaired: Boolean, interfaceName: String): String {
        val metaJson = escapeForScript(metaJson(space, isPaired))
        val bridgeName = jsString(interfaceName)
        return """
        (function() {
          if (window.telos && window.telos.__installed) return;
          var bridgeName = $bridgeName;
          var nativeBridge = window[bridgeName];
          try { delete window[bridgeName]; } catch (e) {}
          var pending = {};
          var seq = 1;
          function invoke(method, params) {
            return new Promise(function(resolve, reject) {
              var id = 'req_' + (seq++);
              pending[id] = { resolve: resolve, reject: reject };
              try {
                if (!nativeBridge) throw new Error('Bridge unavailable');
                nativeBridge.postMessage(JSON.stringify({
                  id: id,
                  method: method,
                  params: params || {}
                }));
              } catch (err) {
                delete pending[id];
                reject(err);
              }
            });
          }
          window.__telosResolve = function(id, ok, value) {
            var p = pending[id];
            if (!p) return;
            delete pending[id];
            if (ok) p.resolve(value);
            else p.reject(new Error(typeof value === 'string' ? value : 'Bridge error'));
          };
          window.__telosReceiveDataUpdate = function(nextData, nextMeta) {
            if (nextMeta && typeof nextMeta === 'object') {
              window.telos.space = Object.assign({}, window.telos.space, nextMeta);
            }
            window.dispatchEvent(new CustomEvent('telos:dataUpdated', { detail: nextData || {} }));
          };
          window.telos = {
            __installed: true,
            space: $metaJson,
            getData: function() { return invoke('getData', {}); },
            setData: function(data, opts) {
              var o = opts || {};
              return invoke('setData', {
                data: data || {},
                mode: o.mode === 'replace' || o.replace === true ? 'replace' : 'merge',
                summary: typeof o.summary === 'string' ? o.summary : null,
                badge: typeof o.badge === 'string' ? o.badge : null
              });
            },
            queryContext: function(scope) {
              return invoke('queryContext', { scope: typeof scope === 'string' ? scope : 'all' });
            },
            runAction: function(action, payload) {
              return invoke('runAction', {
                action: typeof action === 'string' && action.trim() ? action.trim() : 'refresh',
                payload: payload && typeof payload === 'object' ? payload : null
              });
            },
            openChat: function(prompt, opts) {
              var o = opts || {};
              return invoke('openChat', {
                prompt: String(prompt || ''),
                autoSend: o.autoSend !== false
              });
            },
            toast: function(text, level) {
              return invoke('toast', { text: String(text || ''), level: typeof level === 'string' ? level : 'info' });
            },
            haptic: function(style) {
              return invoke('haptic', { style: typeof style === 'string' ? style : 'light' });
            }
          };
        })();
        """.trimIndent()
    }

    fun buildHtml(
        rawHtml: String,
        space: TelosSpaceSummary,
        isPaired: Boolean,
        interfaceName: String
    ): String {
        val lower = rawHtml.lowercase()
        val hasViewport = lower.contains("name=\"viewport\"") || lower.contains("name='viewport'")
        val viewport = if (hasViewport) {
            ""
        } else {
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover\">"
        }
        val headSnippet = buildString {
            append(viewport)
            append("\n")
            append(STRICT_CSP_META)
            append("\n")
            append(DESIGN_TOKENS_STYLE)
            append("\n<script>\n")
            append(bridgeScript(space, isPaired, interfaceName))
            append("\n</script>\n")
        }
        val headRegex = Regex("<head(\\s[^>]*)?>", RegexOption.IGNORE_CASE)
        val headMatch = headRegex.find(rawHtml)
        if (headMatch != null) {
            val insertAt = headMatch.range.last + 1
            return rawHtml.substring(0, insertAt) + "\n" + headSnippet + rawHtml.substring(insertAt)
        }
        val htmlRegex = Regex("<html[^>]*>", RegexOption.IGNORE_CASE)
        val htmlMatch = htmlRegex.find(rawHtml)
        if (htmlMatch != null) {
            val insertAt = htmlMatch.range.last + 1
            return rawHtml.substring(0, insertAt) + "\n<head>\n" + headSnippet + "</head>\n" + rawHtml.substring(insertAt)
        }
        return "<!doctype html><html><head>$headSnippet</head><body>$rawHtml</body></html>"
    }
}

// MARK: - Restricted native bridge + WebView sandbox holder

private class SpaceNativeBridge(
    private val onMessage: (String) -> Unit
) {
    @JavascriptInterface
    fun postMessage(raw: String?) {
        if (raw != null) onMessage(raw)
    }
}

private val SAFE_REQ_ID = Regex("^[A-Za-z0-9_.-]{1,80}$")
private const val MAX_BRIDGE_PAYLOAD_CHARS = 2_000_000
private const val MAX_PARAMS_CHARS = 1_800_000

private class SpaceWebViewHolder(
    private val context: Context,
    private val store: TelosStore,
    private val controller: SpacesController,
    val spaceId: String,
    private val onOpenChat: (String, Boolean) -> Unit,
    private val onHaptic: (String) -> Unit,
    private val onRendererGone: () -> Unit = {}
) {
    val host: String = SpaceHostPolicy.hostFor(spaceId)
    val baseUrl: String = SpaceHostPolicy.baseUrl(spaceId)
    private val dispatcher = SpaceBridgeDispatcher(store, controller, spaceId)

    private var webView: WebView? = null
    private var bridgeInterfaceName: String = ""
    private var loadedVersion: Int = -1
    private var lastDataRevision: Int = -1
    var destroyed: Boolean = false
        private set

    fun ensureWebView(): WebView {
        webView?.let { return it }
        val web = createWebView()
        webView = web
        return web
    }

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    @Suppress("DEPRECATION")
    private fun createWebView(): WebView {
        // No cookies are needed inside sandboxed spaces; third-party cookies disabled below.
        runCatching { CookieManager.getInstance().setAcceptCookie(false) }

        val web = WebView(context)
        val s = web.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.databaseEnabled = false
        s.allowFileAccess = false
        s.allowContentAccess = false
        s.allowFileAccessFromFileURLs = false
        s.allowUniversalAccessFromFileURLs = false
        s.javaScriptCanOpenWindowsAutomatically = false
        s.setSupportMultipleWindows(false)
        s.setGeolocationEnabled(false)
        s.mediaPlaybackRequiresUserGesture = true
        s.cacheMode = WebSettings.LOAD_NO_CACHE
        s.builtInZoomControls = false
        s.displayZoomControls = false
        s.useWideViewPort = true
        s.loadWithOverviewMode = true
        s.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        // Hard block: pages can never issue network requests (fetch/XHR/img/script/WS).
        s.blockNetworkLoads = true
        web.setBackgroundColor(AndroidColor.TRANSPARENT)
        runCatching { CookieManager.getInstance().setAcceptThirdPartyCookies(web, false) }
        // Prevent native long-press context menu from offering external open/share escapes.
        web.isLongClickable = false
        web.setOnLongClickListener { true }

        val interfaceName = "TelosNative_" + UUID.randomUUID().toString().replace("-", "").take(16)
        bridgeInterfaceName = interfaceName
        web.addJavascriptInterface(SpaceNativeBridge { raw -> onBridgeRawMessage(raw) }, interfaceName)
        web.webViewClient = SpaceWebClient()
        web.setDownloadListener { _, _, _, _, _ -> /* downloads blocked */ }
        return web
    }

    fun loadPage(html: String, space: TelosSpaceSummary, versionToken: Int, dataRevision: Int, isPaired: Boolean) {
        if (destroyed) return
        val web = ensureWebView()
        val fullHtml = SpaceDocument.buildHtml(
            rawHtml = html.ifBlank { SpaceDocument.PLACEHOLDER_HTML },
            space = space,
            isPaired = isPaired,
            interfaceName = bridgeInterfaceName
        )
        loadedVersion = versionToken
        lastDataRevision = dataRevision
        web.loadDataWithBaseURL(
            baseUrl,
            fullHtml,
            "text/html",
            "utf-8",
            SpaceHostPolicy.entryUrl(spaceId, versionToken)
        )
    }

    fun update(
        space: TelosSpaceSummary,
        bundle: TelosSpaceBundle,
        versionToken: Int,
        dataRevision: Int,
        isPaired: Boolean
    ) {
        if (destroyed) return
        if (loadedVersion != versionToken) {
            loadPage(bundle.html, space, versionToken, dataRevision, isPaired)
            return
        }
        if (lastDataRevision != dataRevision) {
            lastDataRevision = dataRevision
            pushLatestData(bundle, space, isPaired)
        }
    }

    private fun pushLatestData(bundle: TelosSpaceBundle, space: TelosSpaceSummary, isPaired: Boolean) {
        if (destroyed) return
        val web = webView ?: return
        val dataJs = SpaceDocument.escapeForScript(bundle.data.toString())
        val metaJs = SpaceDocument.escapeForScript(SpaceDocument.metaJson(space, isPaired))
        val js = "window.__telosReceiveDataUpdate && window.__telosReceiveDataUpdate($dataJs, $metaJs);"
        runCatching { web.evaluateJavascript(js, null) }
    }

    fun destroy() {
        if (destroyed) return
        destroyed = true
        val web = webView
        webView = null
        if (web != null) {
            runCatching { web.stopLoading() }
            runCatching { web.removeJavascriptInterface(bridgeInterfaceName) }
            runCatching { web.destroy() }
        }
    }

    // ---- Native bridge message entry (called from JavaBridge thread) ----

    private fun onBridgeRawMessage(raw: String) {
        if (destroyed || raw.length > MAX_BRIDGE_PAYLOAD_CHARS) return
        val web = webView ?: return
        web.post {
            if (destroyed) return@post
            val hostNow = SpaceHostPolicy.hostFromUrl(web.url)
            if (SpaceHostPolicy.hostMatches(hostNow, spaceId)) {
                handleBridgePayload(web, raw)
            } else {
                // Fallback: verify the actual main-frame document origin before accepting any
                // native call. No arbitrary page or external site can pass this check.
                val expected = SpaceDocument.jsString(host)
                val probe = "(function(){try{return location.protocol==='https:'&&location.host===$expected;}catch(e){return false;}})()"
                runCatching {
                    web.evaluateJavascript(probe) { result ->
                        if (result == "true" && !destroyed) {
                            handleBridgePayload(web, raw)
                        }
                    }
                }
            }
        }
    }

    private fun handleBridgePayload(web: WebView, raw: String) {
        val obj = runCatching { TelosJson.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return
        val reqId = (obj["id"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull ?: return
        if (!SAFE_REQ_ID.matches(reqId)) return
        val method = (obj["method"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull ?: return
        if (method.length > 40) return
        val paramsEl = obj["params"]
        if (paramsEl != null && paramsEl !is JsonObject) return
        if (paramsEl != null && paramsEl.toString().length > MAX_PARAMS_CHARS) return
        val params = paramsEl as? JsonObject ?: JsonObject(emptyMap())

        store.scope.launch {
            val result = runCatching {
                dispatcher.dispatch(
                    method = method,
                    params = params,
                    onOpenChat = onOpenChat,
                    onHaptic = onHaptic
                )
            }.getOrElse { err ->
                ai.telos.mobile.core.SpaceBridgeResult(
                    ok = false,
                    value = JsonPrimitive(err.localizedMessage ?: "Bridge error")
                )
            }
            if (method == "setData" && !result.ok) {
                // Roll back any optimistic UI update made before setData failed by re-pushing
                // the last persisted authoritative data snapshot to the page.
                controller.readBundleCached(spaceId)?.let { latest ->
                    pushLatestData(latest, latest.space, store.isPaired)
                }
            }
            resolveJs(web, reqId, result.ok, result.value)
        }
    }

    private fun resolveJs(web: WebView, reqId: String, ok: Boolean, value: JsonElement) {
        if (destroyed) return
        val safeId = SpaceDocument.jsString(reqId)
        val valueJs = SpaceDocument.escapeForScript(value.toString())
        val js = "window.__telosResolve && window.__telosResolve($safeId, ${if (ok) "true" else "false"}, $valueJs);"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            web.post {
                if (!destroyed) runCatching { web.evaluateJavascript(js, null) }
            }
        }
    }

    // ---- Sandboxed WebViewClient ----

    private inner class SpaceWebClient : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            val scheme = uri.scheme?.lowercase()
            val host = uri.host?.lowercase()
            if (scheme == "https" && host == this@SpaceWebViewHolder.host &&
                SpaceHostPolicy.isAllowedPageUrl(uri.toString(), spaceId)
            ) {
                // Internal virtual host page only; never navigated via network anyway.
                return false
            }
            if (request.isForMainFrame && request.hasGesture() && (scheme == "http" || scheme == "https")) {
                // Mirror iOS: explicit user-tap on an http(s) link opens the system browser,
                // never inside the sandboxed WebView.
                openExternal(uri)
            }
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
            // Per-host isolation: only this space's own virtual host is recognized, and all
            // subresource/network traffic is denied (space bundles are single-file inline HTML).
            val reqHost = request.url?.host?.lowercase()
            val onOwnHost = SpaceHostPolicy.hostMatches(reqHost, spaceId)
            val body = if (onOwnHost) "Space network access is disabled" else "Forbidden host"
            return WebResourceResponse(
                "text/plain",
                "utf-8",
                403,
                "Forbidden",
                mapOf("Cache-Control" to "no-store"),
                ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
            )
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            super.onPageStarted(view, url, favicon)
            if (url.isNullOrBlank() || url == "about:blank") return
            if (!SpaceHostPolicy.isAllowedPageUrl(url, spaceId)) {
                // Never let navigation escape the space's virtual host.
                runCatching { view.stopLoading() }
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            // Reclaim the crashed renderer/WebView and let Compose recreate a fresh sandbox holder.
            destroyed = true
            if (webView === view) webView = null
            runCatching { view.removeJavascriptInterface(bridgeInterfaceName) }
            runCatching { view.destroy() }
            onRendererGone()
            return true
        }
    }

    private fun openExternal(uri: Uri) {
        if (destroyed) return
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return
        if (uri.host?.lowercase() == host) return
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { context.startActivity(intent) }
    }
}

private fun performSpaceHaptic(view: View, style: String) {
    val constant = when (style.lowercase()) {
        "medium" -> HapticFeedbackConstants.LONG_PRESS
        "heavy" -> HapticFeedbackConstants.LONG_PRESS
        "success" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            HapticFeedbackConstants.CONFIRM
        } else {
            HapticFeedbackConstants.LONG_PRESS
        }
        "warning", "error" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            HapticFeedbackConstants.REJECT
        } else {
            HapticFeedbackConstants.LONG_PRESS
        }
        else -> HapticFeedbackConstants.VIRTUAL_KEY
    }
    runCatching { view.performHapticFeedback(constant) }
}

// MARK: - Compose WebView bridge (same props/behavior as iOS SandboxedSpaceWebView)

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun SandboxedSpaceWebView(
    space: TelosSpaceSummary,
    bundle: TelosSpaceBundle,
    versionToken: Int,
    dataRevision: Int,
    isPaired: Boolean,
    store: TelosStore,
    controller: SpacesController,
    onOpenChatFromSpace: (String, Boolean) -> Unit,
    modifier: Modifier = Modifier
) {
    val view = LocalView.current
    val openChatState = rememberUpdatedState(onOpenChatFromSpace)
    val hapticHandler: (String) -> Unit = remember(view) { { style -> performSpaceHaptic(view, style) } }
    val spaceId = space.id
    val holderRef = remember(spaceId) { mutableStateOf<SpaceWebViewHolder?>(null) }
    var crashGeneration by remember(spaceId) { mutableStateOf(0) }

    DisposableEffect(spaceId) {
        onDispose {
            holderRef.value?.destroy()
            holderRef.value = null
        }
    }

    key(spaceId, crashGeneration) {
        AndroidView(
            modifier = modifier,
            factory = { ctx ->
                val holder = SpaceWebViewHolder(
                    context = ctx,
                    store = store,
                    controller = controller,
                    spaceId = spaceId,
                    onOpenChat = { prompt, autoSend -> openChatState.value(prompt, autoSend) },
                    onHaptic = hapticHandler,
                    onRendererGone = { crashGeneration += 1 }
                )
                holderRef.value?.destroy()
                holderRef.value = holder
                holder.loadPage(bundle.html, space, versionToken, dataRevision, isPaired)
                holder.ensureWebView()
            },
            update = { _ ->
                holderRef.value?.update(space, bundle, versionToken, dataRevision, isPaired)
            }
        )
    }
}