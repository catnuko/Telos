package ai.telos.mobile.core

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import java.io.File

class TelosVault(context: Context) {
    private val prefs: SharedPreferences = runCatching {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context,
            "telos_secure_vault_v1",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }.getOrElse {
        context.getSharedPreferences("telos_secure_vault_fallback", Context.MODE_PRIVATE)
    }

    fun mask(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return ""
        if (trimmed.length <= 8) return trimmed.take(2) + "••••"
        return "${trimmed.take(4)}••••${trimmed.takeLast(4)}"
    }

    fun saveSessionGrant(value: String) {
        val clean = value.trim()
        if (clean.isEmpty()) {
            prefs.edit().remove("telos_session_grant").apply()
        } else {
            prefs.edit().putString("telos_session_grant", clean).apply()
        }
    }

    fun loadSessionGrant(): String? = prefs.getString("telos_session_grant", null)

    fun saveSecret(scope: String, id: String, secret: String) {
        val key = "secret:$scope:$id"
        val clean = secret.trim()
        if (clean.isEmpty()) {
            prefs.edit().remove(key).apply()
        } else {
            prefs.edit().putString(key, clean).apply()
        }
    }

    fun loadSecret(scope: String, id: String): String? = prefs.getString("secret:$scope:$id", null)

    fun deleteSecret(scope: String, id: String) {
        prefs.edit().remove("secret:$scope:$id").apply()
    }
}

@Serializable
data class CachedSnapshot(
    val state: WireState,
    val meta: DaemonMeta? = null,
    val activeSessionId: String? = null,
    val savedAt: Double
)

class TelosDiskCache(context: Context) {
    private val cacheFile: File = File(File(context.filesDir, "TelosNativeCache").apply { mkdirs() }, "wire_snapshot_v1.json")

    fun load(): CachedSnapshot? = runCatching {
        if (!cacheFile.exists()) return null
        TelosJson.decodeFromString<CachedSnapshot>(cacheFile.readText())
    }.getOrNull()

    fun save(snapshot: CachedSnapshot) {
        runCatching {
            val tmp = File(cacheFile.parentFile, "wire_snapshot_v1.tmp")
            tmp.writeText(TelosJson.encodeToString(snapshot))
            tmp.renameTo(cacheFile)
        }
    }

    fun clear() {
        runCatching { cacheFile.delete() }
    }
}
