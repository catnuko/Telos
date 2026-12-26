package ai.telos.mobile.core

import java.lang.ref.WeakReference
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Kinds of mutations applied to a local Spaces sandbox directory.
 * Used to keep the Spaces UI controller and standalone engine space tools in sync
 * without coupling the engine to TelosStore / Compose state.
 */
enum class SpaceLocalMutationKind {
    UPSERT,
    UPDATE_DATA,
    ROLLBACK,
    DELETE
}

data class SpaceLocalMutation(
    /** Canonical root path of `TelosStandalone/spaces`. */
    val rootPath: String,
    val spaceId: String,
    val kind: SpaceLocalMutationKind,
    /** Storage instance that performed the write; the originating observer can ignore it. */
    val source: Any?,
    /** Bundle updatedAt produced by this write (null for deletes), used to drop superseded events. */
    val updatedAt: Double? = null
)

fun interface SpaceLocalMutationListener {
    fun onSpaceLocalMutation(mutation: SpaceLocalMutation)
}

/**
 * Process-local fan-out for local Space storage mutations.
 *
 * Both [SpacesController] and standalone engine tool dispatch may hold their own
 * [SpaceLocalStorage] instance pointing at the same `TelosStandalone/spaces` root.
 * Writes made through one instance are observed by listeners registered for that root
 * (the emitter ignores its own mutations by checking [SpaceLocalMutation.source]).
 */
object SpaceLocalMutationHub {
    private val listeners = CopyOnWriteArrayList<WeakReference<SpaceLocalMutationListener>>()

    fun addListener(listener: SpaceLocalMutationListener): () -> Unit {
        pruneDead()
        val ref = WeakReference(listener)
        listeners.add(ref)
        return {
            listeners.remove(ref)
            pruneDead()
        }
    }

    fun emit(mutation: SpaceLocalMutation) {
        pruneDead()
        for (ref in listeners) {
            val listener = ref.get() ?: continue
            runCatching { listener.onSpaceLocalMutation(mutation) }
        }
    }

    private fun pruneDead() {
        listeners.removeAll { it.get() == null }
    }
}