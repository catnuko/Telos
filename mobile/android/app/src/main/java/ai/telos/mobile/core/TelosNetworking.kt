package ai.telos.mobile.core

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import android.util.Base64
import kotlinx.coroutines.*
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.URI
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

object TelosUrlPolicy {
    const val NATIVE_USER_AGENT = "TelosMobile/2.0 (Android; Native Jetpack Compose)"
    const val DEFAULT_ADDRESS = "http://10.0.2.2:8787"

    fun parse(raw: String): URI? {
        var trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        if (!trimmed.contains("://")) {
            trimmed = "http://$trimmed"
        }
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        if (host.isEmpty() || !uri.userInfo.isNullOrEmpty()) return null
        if (scheme == "https") return uri
        if (scheme == "http" && isLocalOrLanHost(host)) return uri
        return null
    }

    fun cleanOriginString(uri: URI): String {
        val scheme = uri.scheme?.lowercase() ?: "http"
        val host = uri.host ?: return uri.toString().trimEnd('/')
        val port = uri.port
        val defaultPort = if (scheme == "https") 443 else 80
        return if (port > 0 && port != defaultPort) {
            "$scheme://$host:$port"
        } else {
            "$scheme://$host"
        }
    }

    fun websocketUrl(originString: String): String? {
        val base = parse(originString) ?: return null
        val lower = base.scheme?.lowercase() ?: "http"
        val wsScheme = if (lower == "https" || lower == "wss") "wss" else "ws"
        val host = base.host ?: return null
        val port = base.port
        val defaultPort = if (wsScheme == "wss") 443 else 80
        return if (port > 0 && port != defaultPort) {
            "$wsScheme://$host:$port/ws"
        } else {
            "$wsScheme://$host/ws"
        }
    }

    fun classifyOrigin(uri: URI): Triple<String, Int, String> {
        val host = (uri.host ?: "").lowercase()
        val scheme = (uri.scheme ?: "").lowercase()
        val octets = host.split(".").mapNotNull { it.toIntOrNull() }
        if (octets.size == 4 && octets[0] == 100 && octets[1] in 64..127) {
            return Triple("tailscale", 20, "Tailscale ($host)")
        }
        if (host.endsWith(".ts.net")) {
            return Triple("tailscale", 22, "Tailscale ($host)")
        }
        if (scheme == "http" || host == "localhost" || host.endsWith(".local") || isPrivateIPv4(octets)) {
            return Triple("lan", if (host.endsWith(".local")) 15 else 10, "局域网 ($host)")
        }
        if (host.contains(".relay.")) {
            return Triple("relay", 40, "远程中继 ($host)")
        }
        return Triple("public", 30, "公网隧道 ($host)")
    }

    private fun isPrivateIPv4(octets: List<Int>): Boolean {
        if (octets.size != 4) return false
        if (octets[0] == 127 || octets[0] == 10) return true
        if (octets[0] == 192 && octets[1] == 168) return true
        if (octets[0] == 172 && octets[1] in 16..31) return true
        return false
    }

    fun isLocalOrLanHost(host: String): Boolean {
        if (host == "localhost" || host == "::1" || host.endsWith(".local") || host.endsWith(".ts.net")) {
            return true
        }
        val octets = host.split(".").mapNotNull { it.toIntOrNull() }
        if (octets.size != 4 || octets.any { it !in 0..255 }) return false
        if (octets[0] == 127 || octets[0] == 10 || octets[0] == 100) return true
        if (octets[0] == 192 && octets[1] == 168) return true
        if (octets[0] == 172 && octets[1] in 16..31) return true
        return false
    }

    fun decodeBase64UrlOrigins(encoded: String): List<String> {
        if (encoded.isBlank()) return emptyList()
        return runCatching {
            val bytes = Base64.decode(encoded, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
            TelosJson.decodeFromString<List<String>>(String(bytes, Charsets.UTF_8))
        }.getOrDefault(emptyList())
    }
}

object TelosRouteResolver {
    private val probeBaseClient = OkHttpClient.Builder()
        .retryOnConnectionFailure(false)
        .build()

    suspend fun selectBestRoute(routes: List<TelosRoute>, expectedNodeId: String?): TelosRoute? {
        if (routes.isEmpty()) return null
        val ordered = routes.sortedWith(compareBy({ it.tierRank }, { it.priority }))
        val tiers = listOf(
            0 to 450L,
            1 to 600L,
            2 to 1050L,
            3 to 2600L,
            4 to 3400L
        )
        for ((rank, timeoutMs) in tiers) {
            val group = ordered.filter { it.tierRank == rank }
            if (group.isEmpty()) continue
            val winner = raceGroup(group, expectedNodeId, timeoutMs)
            if (winner != null) return winner
        }
        return null
    }

    private suspend fun raceGroup(
        candidates: List<TelosRoute>,
        expectedNodeId: String?,
        timeoutMs: Long
    ): TelosRoute? = coroutineScope {
        val result = CompletableDeferred<TelosRoute?>()
        val jobs = candidates.map { route ->
            launch(Dispatchers.IO) {
                val ok = probeHealth(route.url, expectedNodeId, timeoutMs)
                if (ok) {
                    result.complete(route)
                }
            }
        }
        launch {
            jobs.joinAll()
            if (!result.isCompleted) result.complete(null)
        }
        val winner = result.await()
        jobs.forEach { it.cancel() }
        winner
    }

    suspend fun probeHealth(originString: String, expectedNodeId: String?, timeoutMs: Long): Boolean =
        withContext(Dispatchers.IO) {
            val base = TelosUrlPolicy.parse(originString) ?: return@withContext false
            val healthUrl = TelosUrlPolicy.cleanOriginString(base) + "/api/health"
            val client = probeBaseClient.newBuilder()
                .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .callTimeout(timeoutMs + 250L, TimeUnit.MILLISECONDS)
                .build()
            val req = Request.Builder()
                .url(healthUrl)
                .header("User-Agent", TelosUrlPolicy.NATIVE_USER_AGENT)
                .get()
                .build()
            runCatching {
                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use false
                    val bodyStr = resp.body?.string() ?: return@use false
                    val decoded = TelosJson.decodeFromString<HealthProbeResponse>(bodyStr)
                    if (decoded.ok != true) return@use false
                    if (!expectedNodeId.isNullOrEmpty() && !decoded.nodeId.isNullOrEmpty() && expectedNodeId != decoded.nodeId) {
                        return@use false
                    }
                    true
                }
            }.getOrDefault(false)
        }

    suspend fun exchangePairCode(
        code: String,
        candidateOrigins: List<String>
    ): Pair<String, PairExchangeResponse>? {
        val parsedRoutes = candidateOrigins.mapNotNull { raw ->
            val u = TelosUrlPolicy.parse(raw) ?: return@mapNotNull null
            val clean = TelosUrlPolicy.cleanOriginString(u)
            val (kind, prio, label) = TelosUrlPolicy.classifyOrigin(u)
            TelosRoute(kind = kind, label = label, url = clean, priority = prio)
        }.sortedWith(compareBy({ it.tierRank }, { it.priority }))

        val best = selectBestRoute(parsedRoutes, expectedNodeId = null)
        if (best != null) {
            postPairExchange(best.url, code)?.let { return best.url to it }
        }
        for (item in parsedRoutes) {
            postPairExchange(item.url, code)?.let { return item.url to it }
        }
        return null
    }

    private suspend fun postPairExchange(originString: String, code: String): PairExchangeResponse? =
        withContext(Dispatchers.IO) {
            val client = probeBaseClient.newBuilder()
                .connectTimeout(4500, TimeUnit.MILLISECONDS)
                .readTimeout(4500, TimeUnit.MILLISECONDS)
                .build()
            val payload = TelosJson.encodeToString(mapOf("code" to code))
            val req = Request.Builder()
                .url("$originString/api/auth/pair-exchange")
                .header("User-Agent", TelosUrlPolicy.NATIVE_USER_AGENT)
                .post(payload.toRequestBody("application/json; charset=utf-8".toMediaType()))
                .build()
            runCatching {
                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use null
                    val bodyStr = resp.body?.string() ?: return@use null
                    val decoded = TelosJson.decodeFromString<PairExchangeResponse>(bodyStr)
                    if (decoded.ok == true) decoded else null
                }
            }.getOrNull()
        }
}

class NetworkWatchdog(context: Context) {
    private val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private var debounceRunnable: Runnable? = null
    private var registered = false
    var onNetworkChanged: (() -> Unit)? = null

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = scheduleNotify()
        override fun onLost(network: Network) = scheduleNotify()
    }

    private fun scheduleNotify() {
        debounceRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = Runnable { onNetworkChanged?.invoke() }
        debounceRunnable = r
        mainHandler.postDelayed(r, 850L)
    }

    fun start() {
        if (registered || cm == null) return
        runCatching {
            cm?.registerDefaultNetworkCallback(callback)
            registered = true
        }
    }

    fun stop() {
        if (!registered || cm == null) return
        runCatching { cm?.unregisterNetworkCallback(callback) }
        registered = false
    }
}

sealed class TelosApiError(message: String) : Exception(message) {
    class InvalidUrl : TelosApiError("无效的服务端地址")
    class Unauthorized(val revoked: Boolean, message: String) : TelosApiError(message)
    class ServerError(val status: Int, message: String) : TelosApiError(message)
}

class TelosApiClient(
    val origin: String,
    private val vault: TelosVault
) {
    companion object {
        val sharedHttpClient: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(25, TimeUnit.SECONDS)
            .writeTimeout(25, TimeUnit.SECONDS)
            .build()

        val wsHttpClient: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.SECONDS)
            .pingInterval(22, TimeUnit.SECONDS)
            .build()

        fun makeWebSocketRequest(origin: String, vault: TelosVault): Request? {
            val wsUrl = TelosUrlPolicy.websocketUrl(origin) ?: return null
            val b = Request.Builder()
                .url(wsUrl)
                .header("User-Agent", TelosUrlPolicy.NATIVE_USER_AGENT)
            val grant = vault.loadSessionGrant()
            if (!grant.isNullOrEmpty()) {
                val enc = URLEncoder.encode(grant, "UTF-8")
                b.header("Cookie", "telos_session=$enc")
            }
            return b.build()
        }

        private fun extractSessionCookie(headers: List<String>): String? {
            for (header in headers) {
                for (segment in header.split(";")) {
                    val trimmed = segment.trim()
                    if (trimmed.startsWith("telos_session=")) {
                        val raw = trimmed.removePrefix("telos_session=")
                        val decoded = runCatching { java.net.URLDecoder.decode(raw, "UTF-8") }.getOrDefault(raw)
                        if (decoded.isNotEmpty()) return decoded
                    }
                }
            }
            return null
        }
    }

    private fun buildRequest(
        path: String,
        method: String = "GET",
        jsonBody: String? = null
    ): Request {
        val fullUrl = origin + path
        val b = Request.Builder()
            .url(fullUrl)
            .header("User-Agent", TelosUrlPolicy.NATIVE_USER_AGENT)
        val grant = vault.loadSessionGrant()
        if (!grant.isNullOrEmpty()) {
            val enc = URLEncoder.encode(grant, "UTF-8")
            b.header("Cookie", "telos_session=$enc")
        }
        val body = jsonBody?.toRequestBody("application/json; charset=utf-8".toMediaType())
        when (method.uppercase()) {
            "GET" -> b.get()
            "DELETE" -> if (body != null) b.delete(body) else b.delete()
            "POST" -> b.post(body ?: ByteArray(0).toRequestBody(null))
            "PUT" -> b.put(body ?: ByteArray(0).toRequestBody(null))
            "PATCH" -> b.patch(body ?: ByteArray(0).toRequestBody(null))
            else -> b.method(method.uppercase(), body)
        }
        return b.build()
    }

    suspend fun requestRaw(
        path: String,
        method: String = "GET",
        jsonBody: String? = null,
        timeoutSec: Long = 25
    ): ByteArray = withContext(Dispatchers.IO) {
        val client = if (timeoutSec == 25L) sharedHttpClient else sharedHttpClient.newBuilder()
            .readTimeout(timeoutSec, TimeUnit.SECONDS)
            .connectTimeout(timeoutSec, TimeUnit.SECONDS)
            .build()
        val req = buildRequest(path, method, jsonBody)
        client.newCall(req).execute().use { resp ->
            val setCookies = resp.headers("Set-Cookie")
            extractSessionCookie(setCookies)?.let { vault.saveSessionGrant(it) }

            val bytes = resp.body?.bytes() ?: ByteArray(0)
            if (resp.code == 401) {
                val errObj = runCatching { TelosJson.parseToJsonElement(String(bytes)) as? JsonObject }.getOrNull()
                val code = errObj?.get("code")?.jsonPrimitive?.contentOrNull
                val errMsg = errObj?.get("error")?.jsonPrimitive?.contentOrNull ?: "需要访问口令验证或重新扫码配对"
                throw TelosApiError.Unauthorized(revoked = code == "device_revoked", message = errMsg)
            }
            if (resp.code !in 200..299) {
                val errObj = runCatching { TelosJson.parseToJsonElement(String(bytes)) as? JsonObject }.getOrNull()
                val errMsg = errObj?.get("error")?.jsonPrimitive?.contentOrNull
                    ?: String(bytes).trim().ifEmpty { "请求失败 (HTTP ${resp.code})" }
                throw TelosApiError.ServerError(resp.code, errMsg)
            }
            bytes
        }
    }

    suspend inline fun <reified T> request(
        path: String,
        method: String = "GET",
        jsonBody: String? = null,
        timeoutSec: Long = 25
    ): T {
        val bytes = requestRaw(path, method, jsonBody, timeoutSec)
        return TelosJson.decodeFromString(String(bytes, Charsets.UTF_8))
    }

    suspend fun requestVoid(
        path: String,
        method: String,
        jsonBody: String? = null,
        timeoutSec: Long = 25
    ) {
        requestRaw(path, method, jsonBody, timeoutSec)
    }

    // Keep the pairing cookie scoped to the configured host even for absolute attachment URLs.
    suspend fun fetchAuthorizedBytes(pathOrUrl: String, timeoutSec: Long = 15): ByteArray =
        withContext(Dispatchers.IO) {
            val base = origin.toHttpUrl()
            val url = base.resolve(pathOrUrl) ?: throw TelosApiError.InvalidUrl()
            val sameHost = url.scheme == base.scheme && url.host == base.host && url.port == base.port
            if (!sameHost && url.scheme != "https") throw TelosApiError.InvalidUrl()
            val request = Request.Builder().url(url).header("User-Agent", TelosUrlPolicy.NATIVE_USER_AGENT)
            if (sameHost) {
                vault.loadSessionGrant()?.takeIf { it.isNotEmpty() }?.let {
                    request.header("Cookie", "telos_session=" + URLEncoder.encode(it, "UTF-8"))
                }
            }
            val client = sharedHttpClient.newBuilder().readTimeout(timeoutSec, TimeUnit.SECONDS)
                .followRedirects(false).followSslRedirects(false).build()
            client.newCall(request.build()).execute().use { resp ->
                if (!resp.isSuccessful) throw IOException("HTTP " + resp.code)
                val body = resp.body ?: return@withContext ByteArray(0)
                val limit = 24L * 1024 * 1024
                if (body.contentLength() > limit || body.source().request(limit + 1)) throw IOException("图片过大")
                body.bytes()
            }
        }
}
