/**
 * The manifest edit, separated from Expo so it can be tested without a prebuild.
 *
 * The shape is `withAndroidManifest`'s: an xml2js tree where every element is a
 * list and every attribute lives under `$`.
 */

/**
 * Add `<profileable android:shell="true"/>` to the single `<application>`.
 *
 * Idempotent: a second application leaves the tree alone rather than stacking a
 * duplicate element, which `aapt2` rejects.
 *
 * @param {{ manifest?: { application?: any[] } }} manifest
 */
function applyProfileable(manifest) {
  const application = manifest?.manifest?.application?.[0]
  if (!application) return manifest

  const existing = application.profileable ?? []
  if (existing.some((entry) => entry?.$?.['android:shell'] === 'true')) return manifest

  application.profileable = [...existing, { $: { 'android:shell': 'true' } }]
  return manifest
}

/** Whether a manifest tree carries the marker. For tests and for the gate. */
function hasProfileable(manifest) {
  const application = manifest?.manifest?.application?.[0]
  return (application?.profileable ?? []).some(
    (entry) => entry?.$?.['android:shell'] === 'true',
  )
}

module.exports = { applyProfileable, hasProfileable }
