package dev.pictor.video

import org.json.JSONObject

/**
 * Whether gate-only behaviour exists in this build.
 *
 * ## Why this is not a runtime flag
 *
 * It was one. `ExportGate.diagnostics` was a `@Volatile var` that a host armed
 * by calling a method — which meant a shipped build was one call away from
 * being able to inject a cadence failure, wedge an export or spend a user's
 * battery hashing every sample of every intermediate. "The production exporter
 * never calls it" is a statement about one file, not about the binary, and the
 * requirement is about the binary.
 *
 * So the decision moved to compile time. [ENABLED] is a `BuildConfig` constant:
 * true in debug, true in a release built with `-PpictorDiagnostics=true`, and
 * false in every other release. No sequence of calls from JavaScript or from
 * native changes it, because there is nothing to change.
 *
 * ## What it guards
 *
 * Two things, and both are needed. Every **mutating** gate method refuses at its
 * first line, so arming is impossible; and every site that would **act** on an
 * injected fault is also guarded, so a value that somehow got set could still
 * not do anything. The second is what makes this a boundary rather than a lock
 * on one door.
 *
 * ## What it does not guard
 *
 * Read-only accounting — the run and resource ledgers, heartbeat counts, the
 * live-temporary list — stays available in release. It is how cleanup is proven
 * rather than asserted, it changes no execution path, and separating it from the
 * fault controls is the point: a diagnostic that alters behaviour is not a
 * diagnostic.
 */
internal object Diagnostics {
    /** Compile-time. Nothing at runtime can change it. */
    val ENABLED: Boolean = BuildConfig.PICTOR_DIAGNOSTICS

    /**
     * The one refusal every mutating gate method returns in a release build.
     *
     * Stable and synchronous: a caller learns immediately that the control does
     * not exist here, rather than believing it armed something.
     */
    fun unavailable(): String =
        JSONObject()
            .put("ok", false)
            .put("diagnostics", false)
            .put("error", "diagnostics unavailable in this build")
            .toString()
}
