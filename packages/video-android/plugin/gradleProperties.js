/**
 * The arithmetic of the config plugin, with nothing Expo-shaped in it.
 *
 * `app.plugin.js` runs only inside a prebuild, where `expo/config-plugins`
 * resolves. This file runs anywhere, which is what lets the rule that matters —
 * *a clean prebuild cannot drop the adapter's minimum SDK* — be a test rather
 * than something someone remembers to check after regenerating the project.
 *
 * The shape it operates on is the one `withGradleProperties` hands over: a flat
 * list of `{ type: 'property' | 'comment' | 'empty', key?, value? }`.
 */

/**
 * The oldest Android the adapter builds against.
 *
 * 24, matching `android/build.gradle` — the two have to agree or a prebuild
 * writes a floor the library then rejects. React Native needs 24 and Media3
 * 1.9.4 declares 23, so nothing below this is reachable anyway.
 *
 * This is a *build* floor. Whether 24..28 actually works is a separate claim,
 * and `docs/research/min-sdk-24.md` records how far it has been taken. A host
 * that wants a higher floor passes one: this raises, never lowers.
 */
const MIN_SDK_VERSION = 24

const MIN_SDK_KEY = 'android.minSdkVersion'

/**
 * Ensure `android.minSdkVersion` is at least `required`.
 *
 * **Raises, never lowers.** A host that already targets 31 has its own reason
 * for it, and an adapter that quietly reset it to 29 would widen that host's
 * support matrix without asking — the sort of change that is discovered in a
 * crash report from a device nobody meant to support.
 *
 * A value that cannot be parsed is treated as absent and replaced, because the
 * alternative is comparing against `NaN` and silently leaving it alone.
 *
 * @param {Array<{type: string, key?: string, value?: string}>} properties
 * @param {number} required
 * @returns {Array<{type: string, key?: string, value?: string}>} a new list
 */
function withMinSdkVersion(properties, required = MIN_SDK_VERSION) {
  const existing = properties.find(
    (entry) => entry.type === 'property' && entry.key === MIN_SDK_KEY,
  )

  if (existing) {
    const current = Number.parseInt(String(existing.value), 10)
    if (Number.isFinite(current) && current >= required) return properties
    return properties.map((entry) =>
      entry === existing ? { ...entry, value: String(required) } : entry,
    )
  }

  return [...properties, { type: 'property', key: MIN_SDK_KEY, value: String(required) }]
}

/** Read the effective value, or null when it is absent or unparseable. */
function readMinSdkVersion(properties) {
  const entry = properties.find((p) => p.type === 'property' && p.key === MIN_SDK_KEY)
  if (!entry) return null
  const value = Number.parseInt(String(entry.value), 10)
  return Number.isFinite(value) ? value : null
}

module.exports = { MIN_SDK_KEY, MIN_SDK_VERSION, readMinSdkVersion, withMinSdkVersion }
